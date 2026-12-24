package com.zeta.z3;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.net.InetAddress;
import java.util.Arrays;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.dnsoverhttps.DnsOverHttps;

@CapacitorPlugin(name = "ZetaNetwork")
public class ZetaNetworkPlugin extends Plugin {
    private final ExecutorService requests = Executors.newFixedThreadPool(5);
    private static Network current;
    private static OkHttpClient client;
    private static boolean recovery;

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("music-network", Context.MODE_PRIVATE);
    }

    @PluginMethod public void status(PluginCall call) {
        SharedPreferences options = prefs(getContext());
        call.resolve(new JSObject().put("wifiOnly", options.getBoolean("wifiOnly", false))
                .put("recover", options.getBoolean("recover", true)));
    }

    @PluginMethod public void configure(PluginCall call) {
        prefs(getContext()).edit().putBoolean("wifiOnly", call.getBoolean("wifiOnly", false))
                .putBoolean("recover", call.getBoolean("recover", true)).apply();
        status(call);
    }

    // Capture the network for a whole transfer, including DNS, redirects and
    // subsequent byte ranges. A Wi-Fi socket cannot migrate to a cellular SIM.
    static synchronized OkHttpClient musicClient(Context context) throws IOException {
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        Network active = manager.getActiveNetwork();
        NetworkCapabilities caps = manager.getNetworkCapabilities(active);
        if (active == null || caps == null) throw new IOException("No connection available.");
        boolean wifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                && !caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
        SharedPreferences options = prefs(context);
        if (!wifi && options.getBoolean("wifiOnly", false)) throw new IOException("Connect to Wi-Fi to use YouTube.");
        boolean recover = wifi && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                && options.getBoolean("recover", true);
        if (client != null && active.equals(current) && recovery == recover) return client;

        Dns system = host -> Arrays.asList(active.getAllByName(host));
        OkHttpClient.Builder builder = new OkHttpClient.Builder()
                .socketFactory(active.getSocketFactory()).dns(system)
                .followSslRedirects(false).connectTimeout(5, TimeUnit.SECONDS)
                .readTimeout(12, TimeUnit.SECONDS);
        if (recover) {
            OkHttpClient resolver = builder.build().newBuilder().callTimeout(5, TimeUnit.SECONDS).build();
            Dns encrypted = new DnsOverHttps.Builder().client(resolver)
                    .url(HttpUrl.get("https://cloudflare-dns.com/dns-query"))
                    .bootstrapDnsHosts(InetAddress.getByName("1.1.1.1"), InetAddress.getByName("1.0.0.1"))
                    .post(true).build();
            builder.dns(new MusicDns(system, encrypted));
        }
        client = builder.build();
        current = active;
        recovery = recover;
        return client;
    }

    @PluginMethod public void request(PluginCall call) {
        requests.execute(() -> {
            try {
                HttpUrl url = HttpUrl.get(call.getString("url", ""));
                String method = call.getString("method", "GET");
                if (!url.isHttps() || url.port() != 443 || !url.username().isEmpty() || !url.password().isEmpty()
                        || !MusicDns.catalogHost(url.host()) || !("GET".equals(method) || "POST".equals(method))) {
                    throw new IOException("Unsupported music request.");
                }
                Request.Builder request = new Request.Builder().url(url);
                JSObject headers = call.getObject("headers", new JSObject());
                for (Iterator<String> names = headers.keys(); names.hasNext(); ) {
                    String key = names.next();
                    if (!key.equalsIgnoreCase("host") && !key.equalsIgnoreCase("content-length")
                            && !key.equalsIgnoreCase("proxy-authorization") && !key.equalsIgnoreCase("accept-encoding")) {
                        request.header(key, headers.getString(key, ""));
                    }
                }
                if ("POST".equals(method)) {
                    String type = headers.getString("content-type", "application/json");
                    request.post(RequestBody.create(call.getString("data", ""), MediaType.get(type)));
                }
                try (Response response = musicClient(getContext()).newCall(request.build()).execute()) {
                    call.resolve(new JSObject().put("status", response.code())
                            .put("type", response.header("Content-Type", ""))
                            .put("data", response.body().string()));
                }
            } catch (Exception error) {
                call.reject(error.getMessage(), error);
            }
        });
    }

    @Override protected void handleOnDestroy() {
        requests.shutdownNow();
    }
}
