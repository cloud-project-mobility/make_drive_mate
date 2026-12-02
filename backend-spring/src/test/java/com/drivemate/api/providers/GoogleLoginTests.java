package com.drivemate.api.providers;

import static org.junit.jupiter.api.Assertions.*;
import com.drivemate.api.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nimbusds.jose.*;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.interfaces.RSAPrivateKey;
import java.security.interfaces.RSAPublicKey;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.transaction.support.TransactionTemplate;

class GoogleLoginTests {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final KeyPair KEYS = keys();
    private static KeyPair keys() {
        try { KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA"); generator.initialize(2048); return generator.generateKeyPair(); }
        catch (Exception error) { throw new IllegalStateException(error); }
    }
    private static String jwt(String nonce, String subject, String email, Map<String, Object> overrides) {
        try {
            JWTClaimsSet.Builder claims = new JWTClaimsSet.Builder().issuer("https://accounts.google.com").audience("synthetic-client")
                    .subject(subject).issueTime(Date.from(Instant.now().minusSeconds(2))).expirationTime(Date.from(Instant.now().plusSeconds(600)))
                    .claim("nonce", nonce).claim("email", email).claim("email_verified", true)
                    .claim("name", "테스트 사용자").claim("given_name", "사용자").claim("family_name", "테스트")
                    .claim("picture", "https://lh3.googleusercontent.com/test-photo");
            overrides.forEach(claims::claim);
            SignedJWT token = new SignedJWT(new JWSHeader(JWSAlgorithm.RS256), claims.build());
            token.sign(new RSASSASigner((RSAPrivateKey) KEYS.getPrivate())); return token.serialize();
        } catch (Exception error) { throw new IllegalStateException(error); }
    }
    private static ProviderSettings settings() {
        return new ProviderSettings(new AppSettings("live", 12, "http://localhost:8081"), new MockEnvironment()
                .withProperty("DRIVEMATE_GOOGLE_CLIENT_ID", "synthetic-client")
                .withProperty("DRIVEMATE_GOOGLE_CLIENT_SECRET", "synthetic-secret")
                .withProperty("DRIVEMATE_GOOGLE_REDIRECT_URI", "http://localhost:18085/api/v1/integrations/google/callback")
                .withProperty("DRIVEMATE_TOKEN_ENCRYPTION_KEY", Base64.getUrlEncoder().encodeToString(new byte[32])));
    }
    private static final String BINDING = "b".repeat(43);
    private record BoundLogin(GoogleLoginService service) {
        Map<String, Object> start(Store.SessionIdentity target) { return service.start(target, "web", BINDING); }
        String callback(String state, String code, String error) { return service.callback(state, code, error, BINDING); }
        Map<String, Object> complete(String ticket) { return service.complete(ticket, BINDING, null); }
    }
    private record Fixture(BoundLogin login, GoogleIntegration calendar, Store store, JdbcTemplate jdbc,
                           AtomicReference<Map<String, Object>> tokenResponse, AtomicInteger calls) { }
    private Fixture fixture() {
        DriverManagerDataSource source = new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1", "sa", "");
        new ResourceDatabasePopulator(new ClassPathResource("schema.sql")).execute(source);
        JdbcTemplate jdbc = new JdbcTemplate(source);
        DataSourceTransactionManager manager = new DataSourceTransactionManager(source);
        Store store = new Store(jdbc, new TransactionTemplate(manager), JSON, new AppSettings("live", 12, "http://localhost:8081"));
        AtomicReference<Map<String, Object>> response = new AtomicReference<>(); AtomicInteger calls = new AtomicInteger();
        ProviderHttp http = new ProviderHttp(JSON, request -> {
            calls.incrementAndGet();
            assertEquals("https://oauth2.googleapis.com/token", request.uri().toString());
            return new ProviderHttp.Reply(200, JSON.writeValueAsBytes(response.get()), null);
        });
        ProviderSettings settings = settings();
        GoogleOAuthClient oauth = new GoogleOAuthClient(settings, http);
        GoogleIntegration calendar = new GoogleIntegration(jdbc, manager, settings, oauth, new GoogleCalendarProvider(http, JSON), JSON);
        calendar.schema();
        GoogleIdentityVerifier verifier = new GoogleIdentityVerifier(settings, NimbusJwtDecoder.withPublicKey((RSAPublicKey) KEYS.getPublic()).build());
        return new Fixture(new BoundLogin(new GoogleLoginService(jdbc, manager, store, oauth, verifier, calendar)), calendar, store, jdbc, response, calls);
    }
    private static Map<String, String> query(Map<String, Object> start) {
        Map<String, String> values = new HashMap<>();
        for (String pair : URI.create((String) start.get("authorization_url")).getRawQuery().split("&")) {
            String[] parts = pair.split("=", 2); values.put(parts[0], URLDecoder.decode(parts[1], StandardCharsets.UTF_8));
        }
        return values;
    }
    private static void ready(Fixture f, Map<String, Object> start, String subject, String email, boolean calendar, boolean refresh) {
        Map<String, Object> token = new HashMap<>(Map.of("access_token", "private-google-access", "token_type", "Bearer", "expires_in", 3600,
                "scope", "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile" + (calendar ? " " + GoogleOAuthClient.SCOPE : ""),
                "id_token", jwt(query(start).get("nonce"), subject, email, Map.of())));
        if (refresh) token.put("refresh_token", "private-google-refresh");
        f.tokenResponse.set(token);
    }
    @SuppressWarnings("unchecked") private static Map<String, Object> session(Map<String, Object> complete) { return (Map<String, Object>) complete.get("session"); }

    @Test void signedOidcCreatesOneUseSessionProfileAndEncryptedCalendarGrant() {
        Fixture f = fixture(); Map<String, Object> start = f.login.start(null); String ticket = (String) start.get("login_ticket");
        Map<String, String> query = query(start);
        assertEquals("openid email profile " + GoogleOAuthClient.SCOPE, query.get("scope"));
        assertEquals("S256", query.get("code_challenge_method")); assertEquals("offline", query.get("access_type"));
        assertFalse(start.get("authorization_url").toString().contains(ticket));
        assertFalse(f.jdbc.queryForObject("SELECT verifier FROM google_login_attempts", String.class).contains(query.get("nonce")));
        assertEquals("pending", f.login.complete(ticket).get("status"));
        ready(f, start, "subject-a", "person@example.test", true, true);
        f.login.callback(query.get("state"), "private-code", null);
        assertThrows(ApiException.class, () -> f.login.callback(query.get("state"), "private-code", null));
        Map<String, Object> result = f.login.complete(ticket), session = session(result);
        Map<String, Object> user = f.store.authenticate((String) session.get("access_token"));
        assertEquals("google", user.get("auth_provider")); assertEquals("subject-a", user.get("google_sub"));
        assertEquals("테스트 사용자", user.get("name")); assertEquals("person@example.test", user.get("email"));
        assertEquals(true, ((Map<?, ?>) result.get("google_calendar")).get("connected"));
        assertFalse(result.toString().contains("private-google"));
        String encrypted = f.jdbc.queryForObject("SELECT encrypted FROM provider_tokens", String.class);
        assertTrue(encrypted.startsWith("v1:")); assertFalse(encrypted.contains("private-google"));
        assertEquals("subject-a", f.jdbc.queryForObject("SELECT google_subject FROM provider_tokens", String.class));
        assertThrows(ApiException.class, () -> f.login.complete(ticket)); assertEquals(1, f.calls.get());
    }

    @Test void identityValidationRejectsWrongIssuerAudienceNonceUnverifiedEmailAndExpiry() {
        GoogleIdentityVerifier verifier = new GoogleIdentityVerifier(settings(), NimbusJwtDecoder.withPublicKey((RSAPublicKey) KEYS.getPublic()).build());
        for (Map<String, Object> invalid : List.of(Map.<String, Object>of("iss", "https://evil.test"), Map.<String, Object>of("aud", List.of("another-client")),
                Map.<String, Object>of("nonce", "wrong"), Map.<String, Object>of("email_verified", false),
                Map.<String, Object>of("azp", "another-client"), Map.<String, Object>of("exp", Date.from(Instant.now().minusSeconds(90))))) {
            assertEquals("google_identity_invalid", assertThrows(ApiException.class,
                    () -> verifier.verify(jwt("expected", "subject-a", "person@example.test", invalid), "expected")).code());
        }
        assertThrows(ApiException.class, () -> verifier.verify("not-a-signed-token", "expected"));
    }

    @Test void localAccountNeedsExplicitAuthenticatedLinkAndPasswordSessionDoesNotBecomeGoogleSession() {
        Fixture f = fixture(); Map<String, Object> local = f.store.register("person@example.test", "test-password-2026");
        String passwordToken = (String) local.get("access_token"), uid = (String) ((Map<?, ?>) local.get("user")).get("id");
        Map<String, Object> start = f.login.start(null); ready(f, start, "subject-a", "person@example.test", true, true);
        assertEquals("google_account_link_required", assertThrows(ApiException.class,
                () -> f.login.callback(query(start).get("state"), "code", null)).code());
        assertEquals(0, f.jdbc.queryForObject("SELECT COUNT(*) FROM google_identities", Integer.class));
        Map<String, Object> link = f.login.start(f.store.authenticateSession(passwordToken)); ready(f, link, "subject-a", "person@example.test", true, true);
        f.login.callback(query(link).get("state"), "code", null);
        Map<String, Object> linked = session(f.login.complete((String) link.get("login_ticket")));
        assertEquals(uid, ((Map<?, ?>) linked.get("user")).get("id"));
        assertEquals("password", f.store.authenticate(passwordToken).get("auth_provider"));
        assertFalse(f.store.authenticate(passwordToken).containsKey("google_sub"));
        assertEquals("google", f.store.authenticate((String) linked.get("access_token")).get("auth_provider"));
    }

    @Test void revokedLinkSessionAndWrongGoogleAccountCannotLink() {
        Fixture f = fixture(); String local = (String) f.store.register("person@example.test", "test-password-2026").get("access_token");
        Map<String, Object> link = f.login.start(f.store.authenticateSession(local)); ready(f, link, "subject-b", "other@example.test", true, true);
        assertEquals("google_account_link_conflict", assertThrows(ApiException.class, () -> f.login.callback(query(link).get("state"), "code", null)).code());
        Map<String, Object> revoked = f.login.start(f.store.authenticateSession(local)); f.store.logout(local);
        assertEquals("google_link_session_expired", assertThrows(ApiException.class, () -> f.login.callback(query(revoked).get("state"), "code", null)).code());
        assertEquals(0, f.jdbc.queryForObject("SELECT COUNT(*) FROM google_identities", Integer.class));
    }

    @Test void calendarDenialStillLogsInAndMissingRefreshNeverPretendsConnected() {
        for (boolean calendar : new boolean[]{false, true}) {
            Fixture f = fixture(); Map<String, Object> start = f.login.start(null); ready(f, start, "subject-a", "person@example.test", calendar, false);
            f.login.callback(query(start).get("state"), "code", null);
            Map<String, Object> result = f.login.complete((String) start.get("login_ticket"));
            assertEquals("complete", result.get("status")); assertEquals(false, ((Map<?, ?>) result.get("google_calendar")).get("connected"));
            assertEquals(0, f.jdbc.queryForObject("SELECT COUNT(*) FROM provider_tokens", Integer.class));
        }
    }

    @Test void repeatLoginUsesStableSubjectAndPreservesOwnRefreshToken() {
        Fixture f = fixture(); Map<String, Object> first = f.login.start(null); ready(f, first, "subject-a", "person@example.test", true, true);
        f.login.callback(query(first).get("state"), "code", null);
        Object uid = ((Map<?, ?>) session(f.login.complete((String) first.get("login_ticket"))).get("user")).get("id");
        Map<String, Object> second = f.login.start(null); ready(f, second, "subject-a", "person@example.test", true, false);
        f.login.callback(query(second).get("state"), "code", null);
        Map<String, Object> result = f.login.complete((String) second.get("login_ticket"));
        assertEquals(uid, ((Map<?, ?>) session(result).get("user")).get("id"));
        assertEquals(true, ((Map<?, ?>) result.get("google_calendar")).get("connected"));
        assertEquals(1, f.jdbc.queryForObject("SELECT COUNT(*) FROM accounts", Integer.class));
    }

    @Test void completionIsAtomicAndExpiryAndDenialAreSafe() throws Exception {
        Fixture f = fixture(); Map<String, Object> start = f.login.start(null); ready(f, start, "subject-a", "person@example.test", true, true);
        f.login.callback(query(start).get("state"), "code", null);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Callable<Boolean> finish = () -> { try { f.login.complete((String) start.get("login_ticket")); return true; } catch (ApiException error) { return false; } };
            List<Future<Boolean>> outcomes = pool.invokeAll(List.of(finish, finish));
            assertNotEquals(outcomes.get(0).get(), outcomes.get(1).get());
            assertEquals(1, f.jdbc.queryForObject("SELECT COUNT(*) FROM sessions", Integer.class));
        } finally { pool.shutdownNow(); }
        Map<String, Object> denied = f.login.start(null);
        ApiException failure = assertThrows(ApiException.class, () -> f.login.callback(query(denied).get("state"), null, "private-upstream-error"));
        assertFalse(failure.getMessage().contains("private-upstream-error"));
        assertEquals("oauth_denied", assertThrows(ApiException.class, () -> f.login.complete((String) denied.get("login_ticket"))).code());
        Map<String, Object> expired = f.login.start(null); f.jdbc.update("UPDATE google_login_attempts SET expires_at=0");
        assertEquals("google_login_expired", assertThrows(ApiException.class, () -> f.login.complete((String) expired.get("login_ticket"))).code());
    }

    @Test void webCallbackAndCompletionRequireOriginalBrowserCookie() {
        Fixture f = fixture(); Map<String, Object> start = f.login.start(null); ready(f, start, "subject-a", "person@example.test", true, true);
        assertEquals("google_browser_mismatch", assertThrows(ApiException.class,
                () -> f.login.service.callback(query(start).get("state"), "code", null, "x".repeat(43))).code());
        assertEquals(0, f.calls.get());
        f.login.callback(query(start).get("state"), "code", null);
        assertEquals("google_browser_mismatch", assertThrows(ApiException.class,
                () -> f.login.service.complete((String) start.get("login_ticket"), null, null)).code());
        assertEquals(0, f.jdbc.queryForObject("SELECT COUNT(*) FROM sessions", Integer.class));
        assertEquals("complete", f.login.complete((String) start.get("login_ticket")).get("status"));
    }

    @Test void nativeTicketAloneCannotRedeemSessionWithoutOneUseReturnCode() {
        Fixture f = fixture(); Map<String, Object> start = f.login.service.start(null, "native", null);
        ready(f, start, "subject-a", "person@example.test", true, true);
        String returnCode = f.login.service.callback(query(start).get("state"), "code", null, null);
        String ticket = (String) start.get("login_ticket");
        assertNotNull(returnCode); assertFalse(returnCode.contains("private"));
        assertEquals("pending", f.login.service.complete(ticket, null, null).get("status"));
        assertEquals("google_return_invalid", assertThrows(ApiException.class,
                () -> f.login.service.complete(ticket, null, "x".repeat(43))).code());
        assertEquals("complete", f.login.service.complete(ticket, null, returnCode).get("status"));
        assertThrows(ApiException.class, () -> f.login.service.complete(ticket, null, returnCode));
    }
}
