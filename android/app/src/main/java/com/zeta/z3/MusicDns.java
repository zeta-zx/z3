package com.zeta.z3;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.List;
import okhttp3.Dns;

/** Keep working system DNS. Recover missing or sinkholed public music hosts only. */
final class MusicDns implements Dns {
    private final Dns network;
    private final Dns encrypted;

    MusicDns(Dns network, Dns encrypted) {
        this.network = network;
        this.encrypted = encrypted;
    }

    static boolean catalogHost(String host) {
        switch (host) {
            case "www.youtube.com":
            case "music.youtube.com":
            case "m.youtube.com":
            case "www.youtube-nocookie.com":
            case "youtubei.googleapis.com":
            case "www.google.com":
            case "www.gstatic.com":
                return true;
            default:
                return false;
        }
    }

    private static List<InetAddress> publicAddresses(List<InetAddress> answers) {
        List<InetAddress> result = new ArrayList<>();
        for (InetAddress ip : answers) {
            if (ip.isAnyLocalAddress() || ip.isLoopbackAddress() || ip.isLinkLocalAddress()
                    || ip.isSiteLocalAddress() || ip.isMulticastAddress()) continue;
            byte[] bytes = ip.getAddress();
            if (bytes.length == 16 && (bytes[0] & 0xfe) == 0xfc) continue;
            result.add(ip);
        }
        return result;
    }

    @Override public List<InetAddress> lookup(String host) throws UnknownHostException {
        if (!catalogHost(host) && !host.endsWith(".googlevideo.com")) return network.lookup(host);
        try {
            List<InetAddress> result = publicAddresses(network.lookup(host));
            if (!result.isEmpty()) return result;
        } catch (UnknownHostException ignored) {
            // An unavailable system resolver can still leave HTTPS working.
        }
        List<InetAddress> result = publicAddresses(encrypted.lookup(host));
        if (result.isEmpty()) throw new UnknownHostException(host);
        return result;
    }
}
