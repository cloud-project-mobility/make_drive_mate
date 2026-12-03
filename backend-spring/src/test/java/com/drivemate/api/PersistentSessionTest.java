package com.drivemate.api;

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

    private String google() {
        String id = UUID.randomUUID().toString();
        String user = store.resolveGoogleIdentity(new GoogleIdentity(id, id + "@example.test", "Test", "Test", "User", null), null);
        return (String) store.newGoogleSession(user).get("access_token");
    }
    private static final long DAY = 86_400_000L;

    @Test void googleActivityMovesOnlyTheIdleDeadline() throws Exception {
        long start = System.currentTimeMillis();
        String token = google();
        String hash = Store.digest(token);
        var issued = store.activeSession(token);
        assertThat(issued.absoluteExpiresAt()).isBetween(start + 30 * DAY, System.currentTimeMillis() + 30 * DAY);
        assertThat(issued.expiresAt()).isBetween(start + 7 * DAY, System.currentTimeMillis() + 7 * DAY);
        jdbc.update("UPDATE sessions SET expires_at=? WHERE token_hash=?", start + 60000, hash);
        http.perform(get("/api/v1/auth/me").header("Authorization", "Bearer " + token)).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("SELECT expires_at FROM sessions WHERE token_hash=?", Long.class, hash))
                .isBetween(start + 7 * DAY, System.currentTimeMillis() + 7 * DAY);
    }

    // Model an already-issued session close to its absolute deadline without waiting 28 days.
    private String withRecordedDeadline(String token, Long deadline) {
        String random = token.substring(0, token.indexOf('.'));
        String previouslyIssued = deadline == null ? random : random + "." + deadline;
        jdbc.update("UPDATE sessions SET token_hash=? WHERE token_hash=?",
                Store.digest(previouslyIssued), Store.digest(token));
        return previouslyIssued;
    }

    @Test void renewalStopsAtTheDeadlineBoundToTheIssuedCredential() throws Exception {
        long cap = System.currentTimeMillis() + 2 * DAY;
        String token = withRecordedDeadline(google(), cap);
        jdbc.update("UPDATE sessions SET expires_at=? WHERE token_hash=?", System.currentTimeMillis() + 60000, Store.digest(token));
        http.perform(post("/api/v1/auth/session/resume").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.expires_at").value(Instant.ofEpochMilli(cap).toString()))
                .andExpect(jsonPath("$.absolute_expires_at").value(Instant.ofEpochMilli(cap).toString()));
    }

    @Test void browserProofCanRecoverUntilTheAbsoluteDeadline() throws Exception {
        String token = google();
        var bind = http.perform(post("/api/v1/auth/session/bind").header("Authorization", "Bearer " + token)
                .header("Origin", "https://example.test")).andExpect(status().isOk()).andReturn().getResponse();
        Cookie cookie = bind.getCookie("drivemate_session");
        assertThat(cookie).isNotNull();
        assertThat(cookie.getMaxAge()).isBetween(30 * 86400 - 10, 30 * 86400);
        assertThat(bind.getHeader("Set-Cookie")).contains("HttpOnly", "Secure", "SameSite=Strict", "Path=/api/v1/auth/session/resume");
        http.perform(post("/api/v1/auth/session/resume").cookie(cookie).contentType(MediaType.APPLICATION_JSON)
                        .content(bind.getContentAsString())).andExpect(status().isOk())
                .andExpect(jsonPath("$.access_token").value(token));
        http.perform(post("/api/v1/auth/session/resume").cookie(cookie)).andExpect(status().isUnauthorized());
        http.perform(get("/api/v1/auth/me").cookie(cookie)).andExpect(status().isUnauthorized());
    }

    @Test void idleAbsoluteRevokedAndUnlinkedSessionsCannotBeRevived() {
        for (String mode : new String[]{"idle", "absolute", "logout", "deleted", "identity"}) {
            String token = mode.equals("absolute") ? withRecordedDeadline(google(), System.currentTimeMillis() - 1) : google();
            String user = jdbc.queryForObject("SELECT user_id FROM sessions WHERE token_hash=?", String.class, Store.digest(token));
            switch (mode) {
                case "idle" -> jdbc.update("UPDATE sessions SET expires_at=0 WHERE token_hash=?", Store.digest(token));
                case "logout" -> store.logout(token);
                case "deleted" -> store.deleteAccount(user);
                case "identity" -> jdbc.update("DELETE FROM google_identities WHERE user_id=?", user);
            }
            assertThatThrownBy(() -> store.activeSession(token)).isInstanceOf(ApiException.class);
            assertThatThrownBy(() -> store.authenticateSession(token)).isInstanceOf(ApiException.class);
        }
    }

    @Test void passwordAndLegacyGoogleSessionsKeepTheirIssuedDeadline() throws Exception {
        long start = System.currentTimeMillis();
        String email = UUID.randomUUID() + "@example.test";
        var password = store.register(email, "synthetic-password");
        String passwordToken = (String) password.get("access_token");
        String id = (String) store.authenticate(passwordToken).get("id");
        store.resolveGoogleIdentity(new GoogleIdentity(UUID.randomUUID().toString(), email, "Test", null, null, null), id);
        long passwordExpiry = Instant.parse((String) password.get("expires_at")).toEpochMilli();
        assertThat(passwordExpiry).isBetween(start + DAY / 2, System.currentTimeMillis() + DAY / 2);
        String legacyToken = withRecordedDeadline(google(), null);
        jdbc.update("UPDATE sessions SET expires_at=? WHERE token_hash=?", passwordExpiry, Store.digest(legacyToken));
        for (String token : new String[]{passwordToken, legacyToken}) {
            http.perform(post("/api/v1/auth/session/resume").header("Authorization", "Bearer " + token))
                    .andExpect(status().isOk()).andExpect(jsonPath("$.expires_at").value(password.get("expires_at")))
                    .andExpect(jsonPath("$.absolute_expires_at").doesNotExist());
        }
    }
}
