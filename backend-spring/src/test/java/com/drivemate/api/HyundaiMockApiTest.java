package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:hyundaimocktest;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "DRIVEMATE_PROVIDER_MODE=live",
        "DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS=mock-one@example.test,mock-two@example.test"
})
@AutoConfigureMockMvc
class HyundaiMockApiTest {
    private static final String PATH = "/api/v1/vehicles/hyundai-mock";
    private static final String PASSWORD = "test-hyundai-mock-password";
    @Autowired MockMvc http;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Store store;
    @Autowired VehicleRegistrationService vehicles;
    @Autowired HyundaiMockService mock;

    @BeforeEach void cleanAccounts() { jdbc.update("DELETE FROM accounts"); jdbc.update("DELETE FROM rate_limits"); }

    private String google(String email) {
        String userId = store.resolveGoogleIdentity(new GoogleIdentity(UUID.randomUUID().toString(), email,
                "Mock tester", "Mock", "Tester", null), null);
        return (String) store.newGoogleSession(userId).get("access_token");
    }

    private Map<String, Object> user(String token) { return store.authenticate(token); }
    private String owner(String token) { return (String) user(token).get("id"); }

    private JsonNode importVehicle(String token) throws Exception {
        return json.readTree(http.perform(post(PATH).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status.source").value("hyundai_mock"))
                .andExpect(jsonPath("$.status.is_mock").value(true)).andExpect(jsonPath("$.status.is_sample").value(false))
                .andExpect(jsonPath("$.status.live_verified").value(false)).andReturn().getResponse().getContentAsString());
    }

    private ObjectNode manual(String id) {
        return json.createObjectNode().put("id", id).put("name", "Existing vehicle").put("model", "Manual model")
                .put("powertrain", "ICE").put("odometerKm", 45678).put("createdAt", "2026-11-01T00:00:00Z");
    }

    @Test void requiresGoogleSessionAndExactServerAllowlistEvenAfterPasswordAccountIsLinked() throws Exception {
        http.perform(post(PATH)).andExpect(status().isUnauthorized());
        http.perform(get(PATH + "/status")).andExpect(status().isUnauthorized());
        String passwordToken = (String) store.register("mock-one@example.test", PASSWORD).get("access_token");
        String id = owner(passwordToken);
        store.resolveGoogleIdentity(new GoogleIdentity("linked-google-subject", "mock-one@example.test", "Tester", null, null, null), id);
        http.perform(post(PATH).header("Authorization", "Bearer " + passwordToken)).andExpect(status().isForbidden());
        http.perform(get(PATH + "/status").header("Authorization", "Bearer " + passwordToken))
                .andExpect(status().isOk()).andExpect(jsonPath("$.eligible").value(false));
        String googleToken = (String) store.newGoogleSession(id).get("access_token");
        importVehicle(googleToken);
        http.perform(get("/api/v1/integrations").header("Authorization", "Bearer " + googleToken))
                .andExpect(status().isOk()).andExpect(jsonPath("$.providers.hyundai.mode").value("sample"))
                .andExpect(jsonPath("$.providers.hyundai.connected").value(false))
                .andExpect(jsonPath("$.providers.hyundai.live_verified").value(false))
                .andExpect(jsonPath("$.providers.hyundai.reason").value("hyundai_sample_not_configured"));
        http.perform(get(PATH).header("Authorization", "Bearer " + passwordToken)).andExpect(status().isForbidden());
        String other = google("other@example.test");
        http.perform(post(PATH).header("Authorization", "Bearer " + other)).andExpect(status().isForbidden());
        http.perform(get(PATH).header("Authorization", "Bearer " + other)).andExpect(status().isForbidden());
        http.perform(get(PATH + "/status").header("Authorization", "Bearer " + other))
                .andExpect(status().isOk()).andExpect(jsonPath("$.eligible").value(false)).andExpect(jsonPath("$.connected").value(false));
        assertThat(vehicles.list(owner(other))).isEmpty();
    }

    @Test void defaultsClosedAndDoesNotTrustEmailWithoutGoogleSubject() {
        Map<String, Object> fabricated = Map.of("id", "test", "email", "mock-one@example.test", "auth_provider", "google");
        assertThat(new HyundaiMockPolicy("mock-one@example.test").eligible(fabricated)).isFalse();
        assertThat(new HyundaiMockPolicy("").eligible(Map.of("email", "mock-one@example.test", "auth_provider", "google", "google_sub", "subject"))).isFalse();
        assertThrows(IllegalArgumentException.class, () -> new HyundaiMockPolicy("*@example.test\ninvalid"));
    }

    @Test void rejectsClientVehicleOrOwnerDataAndUsesCorrectYearCatalogAndAnalysisIdentity() throws Exception {
        String token = google("mock-one@example.test");
        http.perform(post(PATH).header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"mock-one@example.test\",\"ownerId\":\"another\",\"odometerKm\":1}"))
                .andExpect(status().isUnprocessableEntity());
        http.perform(post(PATH).param("ownerId", "another").header("Authorization", "Bearer " + token))
                .andExpect(status().isUnprocessableEntity());
        assertThat(vehicles.list(owner(token))).isEmpty();
        JsonNode result = importVehicle(token);
        http.perform(get(PATH).header("Authorization", "Bearer " + token)).andExpect(status().isOk())
                .andExpect(jsonPath("$.vehicle.catalogId").value("avante-ad-2016"));
        assertThat(result.path("vehicle").path("catalogId").asText()).isEqualTo("avante-ad-2016");
        assertThat(result.path("vehicle").path("modelYear").asInt()).isEqualTo(2016);
        assertThat(result.path("vehicle").path("modelName").asText()).isEqualTo("아반떼");
        assertThat(result.path("vehicle").path("manufacturer").asText()).isEqualTo("현대");
        assertThat(result.path("vehicle").path("fuel").asText()).isEqualTo("휘발유");
        assertThat(result.path("vehicle").path("odometerKm").asDouble()).isEqualTo(100000);
        http.perform(get("/api/v1/vehicle-catalog/avante-ad-2016/image")).andExpect(status().isOk())
                .andExpect(content().contentType(MediaType.IMAGE_JPEG));
    }

    @Test void importIsIdempotentPreservesUserChangesAndKeepsAccountsIsolated() throws Exception {
        String first = google("mock-one@example.test"), second = google("mock-two@example.test");
        vehicles.save(owner(first), "existing", manual("existing"));
        JsonNode initial = importVehicle(first);
        ObjectNode edited = (ObjectNode) initial.path("vehicle").deepCopy();
        edited.put("name", "Renamed mock").put("odometerKm", 100123);
        vehicles.save(owner(first), edited.path("id").asText(), edited);
        JsonNode repeated = importVehicle(first);
        assertThat(repeated.path("vehicle").path("id")).isEqualTo(initial.path("vehicle").path("id"));
        assertThat(repeated.path("vehicle").path("odometerKm").asDouble()).isEqualTo(100123);
        assertThat(repeated.path("vehicle").path("name").asText()).isEqualTo("Renamed mock");
        assertThat(repeated.path("status")).isEqualTo(initial.path("status"));
        http.perform(get(PATH).header("Authorization", "Bearer " + second)).andExpect(status().isNotFound());
        JsonNode other = importVehicle(second);
        assertThat(other.path("vehicle").path("id")).isNotEqualTo(initial.path("vehicle").path("id"));
        assertThat(vehicles.list(owner(first))).hasSize(2);
        assertThat(vehicles.list(owner(first)).stream().filter(v -> "existing".equals(v.get("id"))).findFirst().orElseThrow())
                .containsEntry("odometerKm", 45678.0);
        http.perform(get(PATH + "/status").header("Authorization", "Bearer " + first))
                .andExpect(status().isOk()).andExpect(jsonPath("$.connected").value(true));
    }

    @Test void productionOffersOfficialSampleOnlyToVerifiedAllowlistWithoutSyntheticStatusFallback() throws Exception {
        String allowed = google("mock-one@example.test"), other = google("other@example.test");
        importVehicle(allowed); // Existing legacy vehicle is retained, but does not impersonate the remote sample.
        http.perform(post("/api/v1/vehicles/hyundai-sample/preview").param("powertrain", "ICE").header("Authorization", "Bearer " + allowed))
                .andExpect(status().isServiceUnavailable()).andExpect(jsonPath("$.error.code").value("hyundai_sample_disabled"));
        http.perform(post("/api/v1/vehicles/hyundai-sample").param("powertrain", "ICE").header("Authorization", "Bearer " + other))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.error.code").value("hyundai_sample_not_allowed"));
        http.perform(get("/api/v1/vehicles/hyundai-sample").header("Authorization", "Bearer " + other)).andExpect(status().isForbidden());
        http.perform(get("/api/v1/vehicles/status").param("powertrain", "ICE").header("Authorization", "Bearer " + allowed))
                .andExpect(status().isNotFound()).andExpect(jsonPath("$.error.code").value("hyundai_sample_not_found"));
        http.perform(get("/api/v1/vehicles/status").param("powertrain", "ICE").header("Authorization", "Bearer " + other))
                .andExpect(status().isServiceUnavailable()).andExpect(jsonPath("$.error.code").value("provider_not_configured"));
        assertThat(vehicles.list(owner(allowed))).hasSize(1);
    }

    @Test void concurrentOnboardingCreatesOneVehicleAndRespectsLimit() throws Exception {
        String token = google("mock-one@example.test");
        Map<String, Object> user = user(token);
        vehicles.save(owner(token), "one", manual("one"));
        vehicles.save(owner(token), "two", manual("two"));
        CountDownLatch ready = new CountDownLatch(2), start = new CountDownLatch(1);
        var executor = Executors.newFixedThreadPool(2);
        try {
            var results = List.of(1, 2).stream().map(index -> executor.submit(() -> {
                ready.countDown(); start.await(); return mock.importVehicle(user);
            })).toList();
            assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
            start.countDown();
            assertThat(results.get(0).get(10, TimeUnit.SECONDS)).isEqualTo(results.get(1).get(10, TimeUnit.SECONDS));
            assertThat(vehicles.list(owner(token))).hasSize(3);
        } finally { start.countDown(); executor.shutdownNow(); }
        String full = google("mock-two@example.test");
        for (int index = 0; index < 3; index++) vehicles.save(owner(full), "car-" + index, manual("car-" + index));
        http.perform(post(PATH).header("Authorization", "Bearer " + full)).andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM vehicle_sample_status WHERE user_id=?", Integer.class, owner(full))).isZero();
    }

    @Test void vehicleDeletionCascadesMockAndRevokedSessionCannotReadIt() throws Exception {
        String token = google("mock-one@example.test");
        String id = importVehicle(token).path("vehicle").path("id").asText();
        vehicles.delete(owner(token), id);
        http.perform(get(PATH).header("Authorization", "Bearer " + token)).andExpect(status().isNotFound());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM vehicle_sample_status WHERE user_id=?", Integer.class, owner(token))).isZero();
        importVehicle(token);
        store.logout(token);
        http.perform(get(PATH).header("Authorization", "Bearer " + token)).andExpect(status().isUnauthorized());
    }
}
