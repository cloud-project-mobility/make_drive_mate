package com.drivemate.api.providers;

import com.drivemate.api.ApiException;
import com.drivemate.api.GoogleIdentity;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Locale;
import java.util.Set;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtException;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

/** Google OIDC validation; keys are fetched from Google's fixed HTTPS JWKS endpoint. */
@Component
public class GoogleIdentityVerifier {
    private final ProviderSettings settings;
    private final JwtDecoder decoder;

    @Autowired public GoogleIdentityVerifier(ProviderSettings settings) {
        this.settings = settings;
        SimpleClientHttpRequestFactory requests = new SimpleClientHttpRequestFactory();
        requests.setConnectTimeout(5000); requests.setReadTimeout(10000);
        this.decoder = NimbusJwtDecoder.withJwkSetUri("https://www.googleapis.com/oauth2/v3/certs")
                .restOperations(new RestTemplate(requests)).build();
    }

    GoogleIdentityVerifier(ProviderSettings settings, JwtDecoder decoder) {
        this.settings = settings; this.decoder = decoder;
    }

    public GoogleIdentity verify(String value, String expectedNonce) {
        try {
            if (value == null || value.length() > 16384 || expectedNonce == null) throw new IllegalArgumentException();
            Jwt jwt = decoder.decode(value); // RS256 signature and standard timestamp validation.
            String issuer = jwt.getClaimAsString("iss");
            Instant now = Instant.now();
            if (!Set.of("https://accounts.google.com", "accounts.google.com").contains(issuer)
                    || jwt.getAudience() == null || !jwt.getAudience().contains(settings.googleClientId())
                    || jwt.getExpiresAt() == null || !jwt.getExpiresAt().isAfter(now)
                    || jwt.getIssuedAt() == null || jwt.getIssuedAt().isAfter(now.plusSeconds(60))) throw new IllegalArgumentException();
            String authorizedParty = jwt.getClaimAsString("azp");
            if (authorizedParty != null && !authorizedParty.equals(settings.googleClientId())
                    || jwt.getAudience().size() > 1 && authorizedParty == null) throw new IllegalArgumentException();
            String nonce = jwt.getClaimAsString("nonce");
            if (nonce == null || !MessageDigest.isEqual(nonce.getBytes(StandardCharsets.UTF_8), expectedNonce.getBytes(StandardCharsets.UTF_8))) throw new IllegalArgumentException();
            String subject = jwt.getSubject(), email = jwt.getClaimAsString("email");
            if (subject == null || subject.isBlank() || subject.length() > 255
                    || !Boolean.TRUE.equals(jwt.getClaim("email_verified")) || email == null) throw new IllegalArgumentException();
            email = email.strip().toLowerCase(Locale.ROOT);
            if (email.length() > 254 || !email.matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]+")) throw new IllegalArgumentException();
            String picture = optional(jwt, "picture", 2048);
            if (picture != null) {
                try {
                    URI uri = URI.create(picture);
                    if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) picture = null;
                } catch (IllegalArgumentException ignored) { picture = null; }
            }
            return new GoogleIdentity(subject, email, optional(jwt, "name", 200), optional(jwt, "given_name", 100),
                    optional(jwt, "family_name", 100), picture);
        } catch (JwtException | IllegalArgumentException | NullPointerException | ClassCastException error) {
            throw new ApiException("google_identity_invalid", "Google 계정 인증을 확인할 수 없어요. 다시 로그인해 주세요.", 401);
        }
    }

    private static String optional(Jwt jwt, String key, int maximum) {
        Object value = jwt.getClaim(key);
        if (!(value instanceof String text) || text.isBlank() || text.length() > maximum
                || text.chars().anyMatch(c -> c < 32)) return null;
        return text.strip();
    }
}
