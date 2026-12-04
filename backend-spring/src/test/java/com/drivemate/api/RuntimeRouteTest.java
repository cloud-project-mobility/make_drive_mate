package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = {"spring.datasource.url=jdbc:h2:mem:routes;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "DRIVEMATE_PROVIDER_MODE=mock"})
@AutoConfigureMockMvc
class RuntimeRouteTest {
    @TempDir static Path files;
    static final String trigger = UUID.randomUUID().toString();
    @Autowired MockMvc http;
    @Autowired Store store;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @MockitoBean AssistantService assistant;
    @MockitoBean AuctionEvidenceService auction;
    @MockitoBean WebPushSender push;

    @DynamicPropertySource static void settings(DynamicPropertyRegistry settings) {
        settings.add("DRIVEMATE_ANALYTICS_REPORT", () -> files.resolve("report.json").toString());
        settings.add("DRIVEMATE_ANALYTICS_FRESHNESS", () -> files.resolve("fresh.json").toString());
        settings.add("drivemate.traffic-trigger-sha256", () -> Store.digest(trigger));
    }

    @BeforeAll static void reports() throws Exception {
        Files.writeString(files.resolve("report.json"), """
                {"schema_version":"drivemate-cycle-v1","status":"completed","quality":{},"model":{},"charts":{}}
                """);
        Files.writeString(files.resolve("fresh.json"), """
                {"source_from":"2026-11-01","source_through":"2026-11-22","business_date":"2026-11-23",
                "published_at":"2026-11-23T03:10:00+09:00","data_version":"%s","clean_count":7}
                """.formatted("a".repeat(64)));
    }

    private String token() {
        return (String) store.register(UUID.randomUUID() + "@example.test", "route-test-password").get("access_token");
    }

    @Test void browserResumesTheOriginalSessionUntilLogout() throws Exception {
        String token = token();
        String origin = "http://127.0.0.1:8081";
        var bound = http.perform(post("/api/v1/auth/session/bind").header("Origin", origin)
                .header("Authorization", "Bearer " + token)).andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store")).andReturn().getResponse();
        Cookie cookie = bound.getCookie("drivemate_session");
        org.assertj.core.api.Assertions.assertThat(cookie).isNotNull();
        org.assertj.core.api.Assertions.assertThat(cookie.isHttpOnly()).isTrue();
        String proof = json.readTree(bound.getContentAsByteArray()).get("proof").asText();
        var resume = post("/api/v1/auth/session/resume").cookie(cookie)
                .contentType("application/json").content(json.writeValueAsBytes(Map.of("proof", proof)));
        var original = store.activeSession(token);
        http.perform(resume).andExpect(status().isOk()).andExpect(jsonPath("$.access_token").value(token))
                .andExpect(jsonPath("$.expires_at").value(java.time.Instant.ofEpochMilli(original.expiresAt()).toString()))
                .andExpect(jsonPath("$.user.id").value(original.user().get("id")));
        http.perform(post("/api/v1/auth/session/resume").cookie(cookie)).andExpect(status().isUnauthorized());
        store.logout(token);
        http.perform(resume).andExpect(status().isUnauthorized());
    }

    @Test void nativeRecoveryKeepsTheGoogleIdentityAndRejectsExpiredCredentials() throws Exception {
        String email = UUID.randomUUID() + "@example.test";
        String id = store.resolveGoogleIdentity(new GoogleIdentity(UUID.randomUUID().toString(), email, "Test", null, null, null), null);
        String token = (String) store.newGoogleSession(id).get("access_token");
        var resume = post("/api/v1/auth/session/resume").header("Authorization", "Bearer " + token);
        http.perform(resume).andExpect(status().isOk()).andExpect(jsonPath("$.user.auth_provider").value("google"))
                .andExpect(jsonPath("$.user.email").value(email));
        jdbc.update("UPDATE sessions SET expires_at=0 WHERE user_id=?", id);
        http.perform(resume).andExpect(status().isUnauthorized());
    }

    @Test void planningAndReportsUseAuthenticatedLocalSources() throws Exception {
        String auth = "Bearer " + token();
        http.perform(get("/api/v1/places").param("q","서울").header("Authorization", auth))
                .andExpect(status().isOk()).andExpect(jsonPath("$.source").value("mock"));
        http.perform(get("/api/v1/calendar/events").header("Authorization", auth))
                .andExpect(status().isOk()).andExpect(jsonPath("$.source").value("mock"));
        var route = http.perform(post("/api/v1/routes").header("Authorization",auth).contentType("application/json").content("""
                {"origin":{"longitude":126.9726,"latitude":37.5547},"destination":{"longitude":126.9784,"latitude":37.5666},
                 "arrival_at":"2026-12-03T09:00:00Z"}
                """)).andExpect(request().asyncStarted()).andReturn();
        http.perform(asyncDispatch(route)).andExpect(status().isOk()).andExpect(jsonPath("$.duration_s").isNumber());
        http.perform(get("/api/v1/analytics/latest").header("Authorization",auth)).andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("completed"));
        http.perform(get("/api/v1/analytics/freshness").header("Authorization",auth)).andExpect(status().isOk())
                .andExpect(jsonPath("$.clean_count").value(7));
    }

    @Test void workerRoutesValidateInputAndReturnTheWorkerResponse() throws Exception {
        String auth = "Bearer " + token();
        when(assistant.query(any())).thenReturn(json.createObjectNode().put("answer", "fixture answer"));
        http.perform(post("/api/v1/assistant/query").header("Authorization",auth).contentType("application/json").content("""
                {"question":"차량 점검 방법","context":{"demo":false,"vehicle":null,"maintenance":[],"next_plan":null}}
                """)).andExpect(status().isOk()).andExpect(jsonPath("$.answer").value("fixture answer"));
        when(auction.query(any())).thenReturn(json.createObjectNode().put("ok", true));
        http.perform(post("/api/v1/auction/evidence").header("Authorization",auth).contentType("application/json").content("""
                {"vehicle":{"make":"현대","model":"그랜저","model_year":2023,"age_years":3,
                 "odometer_km":120000,"fuel":"하이브리드"},"monthly_upkeep_krw":300000}
                """)).andExpect(status().isOk()).andExpect(jsonPath("$.ok").value(true));
    }

    @Test void browserCanScheduleResumeAndCancelItsReminder() throws Exception {
        String token = token(), bearer = "Bearer " + token, id = UUID.randomUUID().toString(), device = UUID.randomUUID().toString();
        byte[] point = new byte[65];
        point[0] = 4;
        var base64 = Base64.getUrlEncoder().withoutPadding();
        String key = base64.encodeToString(point);
        when(push.publicKey()).thenReturn(key);
        http.perform(get("/api/v1/web-push/key").header("Authorization", bearer)).andExpect(status().isOk())
                .andExpect(jsonPath("$.publicKey").value(key));
        var input = new WebDriveReminders.Request(id, device, "plan-test", "plan", "주행", "서울",
                System.currentTimeMillis()+3600000, "https://updates.push.services.mozilla.com/wpush/v2/example",
                key, base64.encodeToString(new byte[16]), null);
        var scheduled = http.perform(post("/api/v1/web-push/schedule").header("Authorization",bearer)
                .header("Sec-Fetch-Site","same-origin").contentType("application/json").content(json.writeValueAsBytes(input)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.token").value(id)).andReturn().getResponse();
        Cookie binding = scheduled.getCookie("drivemate_push_session");
        // Advance only the event into the click window. No external notification is sent.
        jdbc.update("UPDATE web_drive_reminders SET event_at=? WHERE token=?", System.currentTimeMillis(), id);
        http.perform(post("/api/v1/web-push/resume").cookie(binding).header("Sec-Fetch-Site","same-origin")
                .contentType("application/json").content(json.writeValueAsBytes(Map.of("token",id,"account",store.authenticate(token).get("id")))))
                .andExpect(status().isOk()).andExpect(jsonPath("$.access_token").value(token));
        http.perform(post("/api/v1/web-push/cancel").header("Authorization",bearer).contentType("application/json")
                .content(json.writeValueAsBytes(Map.of("device",device)))).andExpect(status().isOk());
        http.perform(post("/api/v1/web-push/traffic-tick").header("X-DriveMate-Trigger",trigger)).andExpect(status().isAccepted());
    }
}
