package com.drivemate.api;

import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.gen.ECKeyGenerator;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.security.Security;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.Set;
import nl.martijndwars.webpush.AbstractPushService;
import nl.martijndwars.webpush.Encoding;
import nl.martijndwars.webpush.Notification;
import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
class WebPushSender {
    private final JdbcTemplate jdbc;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3))
            .followRedirects(HttpClient.Redirect.NEVER).build();
    private Signer signer;

    WebPushSender(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        if (Security.getProvider("BC") == null) Security.addProvider(new BouncyCastleProvider());
    }

    static URI endpoint(String value) {
        try {
            URI uri = URI.create(value);
            String host = uri.getHost();
            if (value.length() <= 2048 && "https".equals(uri.getScheme()) && host != null
                    && uri.getUserInfo() == null && uri.getPort() == -1 && uri.getFragment() == null
                    && uri.getPath() != null && uri.getPath().length() > 1
                    && (Set.of("fcm.googleapis.com", "push.services.mozilla.com", "web.push.apple.com").contains(host)
                    || host.endsWith(".push.services.mozilla.com") || host.endsWith(".push.apple.com")
                    || host.endsWith(".notify.windows.com"))) return uri;
        } catch (RuntimeException ignored) { }
        throw ApiException.invalid();
    }

    private record Keys(String publicKey, String privateKey) {}
    private static final class Signer extends AbstractPushService<Signer> {
        final String applicationKey;
        Signer(Keys keys) throws Exception {
            super(keys.publicKey(), keys.privateKey(), "https://github.com/cloud-project-mobility/make_drive_mate");
            applicationKey = keys.publicKey();
        }
        HttpRequest request(Notification notification) throws Exception {
            var encrypted = prepareRequest(notification, Encoding.AES128GCM);
            var request = HttpRequest.newBuilder(endpoint(encrypted.getUrl())).timeout(Duration.ofSeconds(5));
            encrypted.getHeaders().forEach(request::header);
            return request.POST(HttpRequest.BodyPublishers.ofByteArray(encrypted.getBody())).build();
        }
    }

    private synchronized Signer signer() {
        if (signer != null) return signer;
        try {
            List<Keys> saved = keys();
            if (saved.isEmpty()) {
                var pair = new ECKeyGenerator(Curve.P_256).generate();
                byte[] point = ByteBuffer.allocate(65).put((byte) 4).put(pair.getX().decode()).put(pair.getY().decode()).array();
                String publicKey = Base64.getUrlEncoder().withoutPadding().encodeToString(point);
                try {
                    jdbc.update("INSERT INTO web_push_identity(id, public_key, private_key) VALUES (1,?,?)", publicKey, pair.getD().toString());
                } catch (DuplicateKeyException anotherTaskInitialized) { /* All ECS tasks use the winning key. */ }
                saved = keys();
            }
            signer = new Signer(saved.get(0));
            return signer;
        } catch (Exception e) {
            throw new IllegalStateException("Could not initialize application Web Push identity", e);
        }
    }

    private List<Keys> keys() {
        return jdbc.query("SELECT public_key,private_key FROM web_push_identity WHERE id=1",
                (r, n) -> new Keys(r.getString(1), r.getString(2)));
    }

    String publicKey() { return signer().applicationKey; }

    HttpRequest prepare(String endpoint, String key, String auth, byte[] payload, int ttl) throws Exception {
        return signer().request(new Notification(endpoint, key, auth, payload, ttl));
    }

    int send(String endpoint, String key, String auth, byte[] payload, int ttl) throws Exception {
        return http.send(prepare(endpoint, key, auth, payload, ttl), HttpResponse.BodyHandlers.discarding()).statusCode();
    }
}
