package com.drivemate.api;

import com.drivemate.api.providers.HyundaiSampleProvider;
import com.drivemate.api.providers.ProviderException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:hyundaigooglesample;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "DRIVEMATE_PROVIDER_MODE=live", "DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS=sample-eligible@example.test"})
@AutoConfigureMockMvc
class HyundaiGoogleSampleApiTest {
    static final String PATH = "/api/v1/vehicles/hyundai-sample";
    static final String EMAIL = "sample-eligible@example.test";
    @Autowired MockMvc http;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired Store store;
    @Autowired VehicleRegistrationService vehicles;
    @Autowired HyundaiMockService legacyMock;
    @MockitoBean HyundaiSampleProvider provider;

    @BeforeEach void setup() {
        jdbc.update("DELETE FROM accounts");
        jdbc.update("DELETE FROM rate_limits");
        reset(provider);
        when(provider.configured()).thenReturn(true);
        when(provider.fetch("ICE")).thenReturn(sample(12500));
    }
    private Map<String, Object> sample(double distance) {
        Map<String, Object> value = new LinkedHashMap<>();
        value.putAll(Map.of("source", "hyundai_sample", "is_mock", true, "is_sample", true,
                "vehicle_profile_source", "user_selected_app_category", "provider_vehicle_id", "official-sample-fixture",
                "model", "현대 샘플 차량 · 차종 미확인", "powertrain", "ICE", "odometer_km", distance,
                "received_at", Instant.now().toString(), "transport_verified", false));
        return value;
    }
    private String google(String email) {
        String id = store.resolveGoogleIdentity(new GoogleIdentity(UUID.randomUUID().toString(), email, "Sample tester", null, null, null), null);
        return (String) store.newGoogleSession(id).get("access_token");
    }
    private String owner(String token) { return (String) store.authenticate(token).get("id"); }
    private ObjectNode details() {
        return json.createObjectNode().put("name", "내가 정한 별명").put("model", "현대 아반떼 · 2016")
                .put("catalogId", "avante-ad-2016").put("manufacturer", "현대").put("modelName", "아반떼")
                .put("modelYear", 2016).put("fuel", "휘발유");
    }
    private JsonNode save(String token, JsonNode details) throws Exception {
        return json.readTree(http.perform(post(PATH).param("powertrain", "ICE").header("Authorization", "Bearer " + token)
                .contentType("application/json").content(json.writeValueAsBytes(details)))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
    }

    @Test void loginAndReadOnlyModeNeverImportAndManualPreviewNeverWrites() throws Exception {
        String token = google(EMAIL);
        http.perform(get("/api/v1/vehicles/hyundai-registration").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.mode").value("sample"));
        verify(provider, never()).fetch(anyString());
        assertThat(vehicles.list(owner(token))).isEmpty();
        http.perform(post(PATH + "/preview").param("powertrain", "ICE").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status.odometer_km").value(12500))
                .andExpect(jsonPath("$.status.source").value("hyundai_sample"))
                .andExpect(jsonPath("$.status.vehicle_profile_source").value("user_selected_app_category"))
                .andExpect(jsonPath("$.vehicle").doesNotExist());
        assertThat(vehicles.list(owner(token))).isEmpty();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM vehicle_sample_status", Integer.class)).isZero();
        verify(provider, times(1)).fetch("ICE");
    }

    @Test void explicitSaveUsesProviderDistanceAndEditableIdentityWithoutReplacingLegacyCars() throws Exception {
        String token = google(EMAIL), id = owner(token);
        JsonNode legacy = json.valueToTree(legacyMock.importVehicle(store.authenticate(token)));
        String legacyId = legacy.path("vehicle").path("id").asText();
        ObjectNode existing = (ObjectNode) legacy.path("vehicle").deepCopy();
        existing.put("odometerKm", 100321).put("name", "기존 기록");
        vehicles.save(id, legacyId, existing);
        JsonNode result = save(token, details());
        assertThat(result.path("vehicle").path("id").asText()).isNotEqualTo(legacyId);
        assertThat(result.path("vehicle").path("name").asText()).isEqualTo("내가 정한 별명");
        assertThat(result.path("vehicle").path("modelYear").asInt()).isEqualTo(2016);
        assertThat(result.path("vehicle").path("catalogId").asText()).isEqualTo("avante-ad-2016");
        assertThat(result.path("vehicle").path("odometerKm").asDouble()).isEqualTo(12500);
        assertThat(result.path("status").path("model").asText()).contains("차종 미확인");
        assertThat(vehicles.list(id)).hasSize(2);
        assertThat(vehicles.list(id).stream().filter(car -> legacyId.equals(car.get("id"))).findFirst().orElseThrow())
                .containsEntry("name", "기존 기록").containsEntry("odometerKm", 100321.0);
        http.perform(get("/api/v1/vehicles/status").param("powertrain", "ICE").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data_source").value("hyundai_sample"))
                .andExpect(jsonPath("$.odometer_km").value(12500));
    }

    @Test void anotherGoogleAccountReachesOwnerConsentAfterTheSampleIsSaved() throws Exception {
        String eligible = google(EMAIL);
        save(eligible, details());
        String other = google("ordinary@example.test");
        http.perform(get("/api/v1/vehicles/hyundai-registration").header("Authorization", "Bearer " + other))
                .andExpect(status().isOk()).andExpect(jsonPath("$.mode").value("owner"));
        http.perform(get(PATH).header("Authorization", "Bearer " + other)).andExpect(status().isForbidden());
        assertThat(vehicles.list(owner(other))).isEmpty();
        assertThat(vehicles.list(owner(eligible))).hasSize(1);
        verify(provider, times(1)).fetch("ICE");
    }

    @Test void refreshPreservesAccumulatedTripDistanceAndChosenIdentity() throws Exception {
        String token = google(EMAIL);
        JsonNode first = save(token, details());
        ObjectNode driven = (ObjectNode) first.path("vehicle").deepCopy();
        driven.put("odometerKm", 13000);
        vehicles.save(owner(token), driven.path("id").asText(), driven);
        when(provider.fetch("ICE")).thenReturn(sample(12600));
        JsonNode result = save(token, json.createObjectNode().put("name", "새 별명"));
        assertThat(result.path("vehicle").path("odometerKm").asDouble()).isEqualTo(13000);
        assertThat(result.path("status").path("odometer_km").asDouble()).isEqualTo(12600);
        assertThat(result.path("vehicle").path("catalogId").asText()).isEqualTo("avante-ad-2016");
        assertThat(result.path("vehicle").path("name").asText()).isEqualTo("새 별명");
        assertThat(vehicles.list(owner(token))).hasSize(1);
    }

    @Test void productionSampleRequiresCurrentGoogleSessionAndExactAllowlist() throws Exception {
        http.perform(post(PATH + "/preview").param("powertrain", "ICE")).andExpect(status().isUnauthorized());
        String password = (String) store.register(EMAIL, "sample-test-password").get("access_token");
        store.resolveGoogleIdentity(new GoogleIdentity("linked-subject", EMAIL, "Linked", null, null, null), owner(password));
        String other = google("other@example.test");
        for (String token : java.util.List.of(password, other)) {
            http.perform(post(PATH + "/preview").param("powertrain", "ICE").header("Authorization", "Bearer " + token)).andExpect(status().isForbidden());
            http.perform(post(PATH).param("powertrain", "ICE").header("Authorization", "Bearer " + token)).andExpect(status().isForbidden());
            http.perform(get(PATH).header("Authorization", "Bearer " + token)).andExpect(status().isForbidden());
        }
        verify(provider, never()).fetch(anyString());
    }

    @Test void rejectsClientProviderDataAndProviderFailuresDoNotCreateVehicles() throws Exception {
        String token = google(EMAIL);
        http.perform(post(PATH).param("powertrain", "ICE").header("Authorization", "Bearer " + token)
                .contentType("application/json").content("{\"odometerKm\":1,\"ownerId\":\"other\"}"))
                .andExpect(status().isUnprocessableEntity());
        http.perform(post(PATH + "/preview").param("powertrain", "ICE").param("ownerId", "other")
                .header("Authorization", "Bearer " + token)).andExpect(status().isUnprocessableEntity());
        verify(provider, never()).fetch(anyString());
        when(provider.fetch("ICE")).thenThrow(new ProviderException("provider_timeout", "Timeout", 504));
        http.perform(post(PATH + "/preview").param("powertrain", "ICE").header("Authorization", "Bearer " + token))
                .andExpect(status().isGatewayTimeout());
        assertThat(vehicles.list(owner(token))).isEmpty();
    }
}
