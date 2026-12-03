package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties={"spring.datasource.url=jdbc:h2:mem:persistent;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "DRIVEMATE_PROVIDER_MODE=live", "DRIVEMATE_GOOGLE_CLIENT_ID=synthetic-client", "DRIVEMATE_GOOGLE_CLIENT_SECRET=synthetic-secret",
        "DRIVEMATE_TOKEN_ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
        "DRIVEMATE_GOOGLE_REDIRECT_URI=https://example.test/api/v1/integrations/google/callback",
        "DRIVEMATE_CORS_ORIGINS=https://example.test"})
@AutoConfigureMockMvc
class PersistentSessionTest {
    @Autowired Store store;
    @Autowired JdbcTemplate jdbc;
    @Autowired MockMvc http;
    @Autowired ObjectMapper json;

    private String google() {
        String id = UUID.randomUUID().toString();
        String user = store.resolveGoogleIdentity(new GoogleIdentity(id, id + "@example.test", "Test", "Test", "User", null), null);
        return (String) store.newGoogleSession(user).get("access_token");
    }
    @Test void nativeSessionSurvivesRestartRenewsIdleLimitAndKeepsAbsoluteDeadline() throws Exception {
        String token = google();
        var response = http.perform(post("/api/v1/auth/session/remember").header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"platform\":\"native\"}"))
                .andExpect(status().isOk()).andExpect(header().doesNotExist("Set-Cookie")).andReturn().getResponse();
        var result = json.readTree(response.getContentAsString());
        assertThat(result.get("access_token").asText()).isEqualTo(token);
        assertThat(Instant.parse(result.get("expires_at").asText())).isAfter(Instant.now().plusSeconds(6 * 86400));
        long absolute = jdbc.queryForObject("SELECT persistent_expires_at FROM sessions WHERE token_hash=?", Long.class, Store.digest(token));
        jdbc.update("UPDATE sessions SET expires_at=? WHERE token_hash=?", System.currentTimeMillis() + 10000, Store.digest(token));
        http.perform(post("/api/v1/auth/session/resume").header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.user.auth_provider").value("google"));
        store.persistentGoogleSession(token, true);
        assertThat(jdbc.queryForObject("SELECT persistent_expires_at FROM sessions WHERE token_hash=?", Long.class, Store.digest(token))).isEqualTo(absolute);
    }
    @Test void cookieRequiresExactOriginJsonAndCannotAuthenticateOrdinaryApis() throws Exception {
        String token = google();
        var response = http.perform(post("/api/v1/auth/session/remember").header("Authorization", "Bearer " + token)
                .header("Origin", "https://example.test").contentType(MediaType.APPLICATION_JSON).content("{\"platform\":\"web\"}"))
                .andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store")).andReturn().getResponse();
        assertThat(response.getHeader("Set-Cookie")).contains("HttpOnly", "Secure", "SameSite=Lax", "Path=/api/v1/auth/session");
        Cookie cookie = response.getCookie("drivemate_session");
        http.perform(post("/api/v1/auth/session/resume").cookie(cookie).header("Origin", "https://example.test")
                .contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isOk());
        for (String origin : new String[]{"https://evil.test", "null", ""})
            http.perform(post("/api/v1/auth/session/resume").cookie(cookie).header("Origin", origin)
                    .contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isForbidden());
        http.perform(post("/api/v1/auth/session/resume").cookie(cookie).header("Origin", "https://example.test")
                .contentType(MediaType.TEXT_PLAIN).content("{}")).andExpect(status().isUnsupportedMediaType());
        http.perform(get("/api/v1/auth/me").cookie(cookie)).andExpect(status().isUnauthorized());
    }
    @Test void idleAbsoluteExpiryAndRevocationCannotBeResumedOrPromotedAgain() {
        for (String mode : new String[]{"idle", "absolute", "logout", "deleted", "identity"}) {
            String token = google();
            String user = (String) store.authenticate(token).get("id");
            store.persistentGoogleSession(token, true);
            switch (mode) {
                case "idle" -> jdbc.update("UPDATE sessions SET expires_at=? WHERE token_hash=?", System.currentTimeMillis() - 1000, Store.digest(token));
                case "absolute" -> jdbc.update("UPDATE sessions SET persistent_expires_at=? WHERE token_hash=?", System.currentTimeMillis() - 1000, Store.digest(token));
                case "logout" -> store.logout(token);
                case "deleted" -> store.deleteAccount(user);
                case "identity" -> jdbc.update("DELETE FROM google_identities WHERE user_id=?", user);
            }
            assertThatThrownBy(() -> store.persistentGoogleSession(token, false)).isInstanceOf(ApiException.class);
            assertThatThrownBy(() -> store.persistentGoogleSession(token, true)).isInstanceOf(ApiException.class);
        }
    }
    @Test void passwordAndUnrememberedSessionsCannotBecomePersistentByResume() {
        String token = google();
        assertThatThrownBy(() -> store.persistentGoogleSession(token, false)).isInstanceOf(ApiException.class);
        var password = store.register(UUID.randomUUID() + "@example.test", "synthetic-password");
        assertThatThrownBy(() -> store.persistentGoogleSession((String) password.get("access_token"), true)).isInstanceOf(ApiException.class);
    }
    @Test void renewalIsCappedAtOriginalDeadline() {
        String token = google();
        store.persistentGoogleSession(token, true);
        long bound = System.currentTimeMillis() + 60_000;
        jdbc.update("UPDATE sessions SET persistent_expires_at=? WHERE token_hash=?", bound, Store.digest(token));
        var next = store.persistentGoogleSession(token, false);
        assertThat(Instant.parse((String) next.get("expires_at")).toEpochMilli()).isEqualTo(bound);
    }
}
