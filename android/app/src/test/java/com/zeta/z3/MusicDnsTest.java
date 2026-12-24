package com.zeta.z3;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import okhttp3.Dns;
import org.junit.Test;
import static org.junit.Assert.*;

public class MusicDnsTest {
    private final Dns missing = host -> { throw new UnknownHostException(host); };
    private final Dns unused = host -> { throw new AssertionError("Unexpected encrypted lookup for " + host); };
    private static List<InetAddress> answers(String ip) throws UnknownHostException {
        return Collections.singletonList(InetAddress.getByName(ip));
    }

    @Test public void healthyNetworksKeepTheirDns() throws Exception {
        Dns dns = new MusicDns(host -> answers("8.8.8.8"), unused);
        assertEquals(answers("8.8.8.8"), dns.lookup("music.youtube.com"));
    }

    @Test public void filteredMusicAndAudioHostsRecover() throws Exception {
        for (String host : Arrays.asList("www.youtube.com", "youtubei.googleapis.com",
                "www.youtube-nocookie.com", "rr1---test.googlevideo.com")) {
            Dns alternate = name -> {
                assertEquals(host, name);
                return answers("8.8.4.4");
            };
            assertEquals(answers("8.8.4.4"), new MusicDns(missing, alternate).lookup(host));
            for (String ip : Arrays.asList("0.0.0.0", "127.0.0.1", "::1", "fc00::1", "192.168.1.1")) {
                assertEquals(answers("8.8.4.4"), new MusicDns(name -> answers(ip), alternate).lookup(host));
            }
        }
    }

    @Test public void unrelatedAndLookalikeDomainsStayLocal() throws Exception {
        Dns dns = new MusicDns(host -> answers("127.0.0.1"), unused);
        for (String host : Arrays.asList("localhost", "wayship.link", "youtube.com.example", "notgooglevideo.com")) {
            assertEquals(answers("127.0.0.1"), dns.lookup(host));
        }
    }

    @Test public void rejectPrivateAnswersFromFallback() throws Exception {
        try {
            new MusicDns(missing, name -> answers("10.0.0.1")).lookup("music.youtube.com");
            fail("Expected lookup failure");
        } catch (UnknownHostException expected) {
            assertEquals("music.youtube.com", expected.getMessage());
        }
    }
}
