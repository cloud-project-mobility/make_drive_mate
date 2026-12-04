package com.drivemate.api;

import com.drivemate.api.providers.HyundaiOwnerClient;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = {"spring.datasource.url=jdbc:h2:mem:hyundaiowner;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS=reserved@example.test,pending@example.test,active@example.test"})
@AutoConfigureMockMvc
class HyundaiOwnerApiTest {
    static final String BASE = "/api/v1/integrations/hyundai";
    static final HyundaiOwnerClient.Car CAR = new HyundaiOwnerClient.Car("provider-private-identity", "내 차", "아이오닉 5", "EV");
    @Autowired MockMvc http;
    @Autowired Store store;
    @Autowired JdbcTemplate db;
    @Autowired ObjectMapper json;
    @MockitoBean HyundaiOwnerClient client;

    @BeforeEach void provider() {
        when(client.authorize(anyString())).thenAnswer(call -> "https://prd.kr-ccapi.hyundai.com/api/v1/user/oauth2/authorize?state=" + call.getArgument(0));
        when(client.encryptionKey()).thenReturn(new byte[32]);
        when(client.exchange("temporary-code")).thenReturn(new HyundaiOwnerClient.Access("synthetic-owner-access", 600));
        when(client.cars("synthetic-owner-access")).thenReturn(List.of(CAR));
        when(client.odometer("synthetic-owner-access", CAR)).thenReturn(19254.5, 18000.0);
    }
    private String account() {
        return (String) store.register(UUID.randomUUID() + "@example.test", "owner-test-password").get("access_token");
    }
    private String start(String login) throws Exception {
        String body = http.perform(post(BASE + "/authorize").header("Authorization", "Bearer " + login))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        return URI.create(json.readTree(body).path("authorization_url").textValue()).getQuery().substring(6);
    }
    private String callback(String state) throws Exception {
        String next = consentForm(state);
        var reply = http.perform(get(BASE + "/callback").param("state", next).param("userId", "owner"))
                .andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store")).andReturn().getResponse().getContentAsString();
        var digits = Pattern.compile("(?<![0-9])[0-9]{8}(?![0-9])").matcher(reply);
        assertThat(digits.find()).isTrue();
        return digits.group();
    }
    private String consentForm(String state) throws Exception {
        String form = http.perform(get(BASE + "/callback").param("state", state).param("code", "temporary-code"))
                .andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(header().string("Referrer-Policy", "no-referrer"))
                .andReturn().getResponse().getContentAsString();
        assertThat(form).contains("method=post", "action='https://dev.kr-ccapi.hyundai.com/api/v1/car-service/terms/agreement'",
                "name=token value='Bearer synthetic-owner-access'").doesNotContain("client_secret", "refresh_token", "<script");
        var match = Pattern.compile("name=state value='([A-Za-z0-9_-]{43})'").matcher(form);
        assertThat(match.find()).isTrue();
        return match.group(1);
    }
    private org.springframework.test.web.servlet.ResultActions confirm(String login, String code) throws Exception {
        return http.perform(post(BASE + "/confirm").header("Authorization", "Bearer " + login).contentType("application/json")
                .content(json.writeValueAsBytes(java.util.Map.of("code", code))));
    }
    @Test void verifiedSampleAccountCannotUseOwnerFlowAndOnlyGoogleCanRequestSample() throws Exception {
        String password = (String) store.register("reserved@example.test", "owner-test-password").get("access_token");
        String uid = (String) store.authenticate(password).get("id");
        store.resolveGoogleIdentity(new GoogleIdentity("mock-reserved-sub", "reserved@example.test", "Mock", null, null, null), uid);
        String google = (String) store.newGoogleSession(uid).get("access_token");
        clearInvocations(client);
        http.perform(get("/api/v1/vehicles/hyundai-registration").header("Authorization", "Bearer " + password))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.error.code").value("hyundai_google_sign_in_required"));
        http.perform(get("/api/v1/vehicles/hyundai-registration").header("Authorization", "Bearer " + google))
                .andExpect(status().isOk()).andExpect(jsonPath("$.mode").value("sample"));
        for (String token : List.of(password, google)) {
            http.perform(post(BASE + "/authorize").header("Authorization", "Bearer " + token)).andExpect(status().isForbidden());
            confirm(token, "12345678").andExpect(status().isForbidden());
            http.perform(get(BASE + "/vehicles").header("Authorization", "Bearer " + token)).andExpect(status().isForbidden());
            http.perform(post(BASE + "/vehicles/hyundai-" + "a".repeat(64) + "/import").header("Authorization", "Bearer " + token))
                    .andExpect(status().isForbidden());
            http.perform(post("/api/v1/vehicles/hyundai-sample").param("powertrain", "ICE").header("Authorization", "Bearer " + token))
                    .andExpect(status().is(token.equals(google) ? 503 : 403));
        }
        verifyNoInteractions(client);
    }

    @Test void linkingMockIdentityInvalidatesAlreadyStartedOwnerCallback() throws Exception {
        String password = (String) store.register("pending@example.test", "owner-test-password").get("access_token");
        String state = start(password);
        String uid = (String) store.authenticate(password).get("id");
        store.resolveGoogleIdentity(new GoogleIdentity("mock-pending-sub", "pending@example.test", "Mock", null, null, null), uid);
        http.perform(get(BASE + "/callback").param("state", state).param("code", "temporary-code"))
                .andExpect(status().isForbidden());
        verify(client, never()).exchange(anyString());
        assertThat(db.queryForObject("SELECT COUNT(*) FROM hyundai_owner_sessions WHERE user_id=?", Integer.class, uid)).isZero();
    }

    @Test void linkingMockIdentityBlocksPreviouslyActiveOwnerGrantWithoutChangingSavedGarage() throws Exception {
        String password = (String) store.register("active@example.test", "owner-test-password").get("access_token");
        confirm(password, callback(start(password))).andExpect(status().isOk());
        String uid = (String) store.authenticate(password).get("id");
        store.resolveGoogleIdentity(new GoogleIdentity("mock-active-sub", "active@example.test", "Mock", null, null, null), uid);
        clearInvocations(client);
        http.perform(get(BASE + "/vehicles").header("Authorization", "Bearer " + password)).andExpect(status().isForbidden());
        http.perform(post(BASE + "/vehicles/hyundai-" + "a".repeat(64) + "/import").header("Authorization", "Bearer " + password))
                .andExpect(status().isForbidden());
        verifyNoInteractions(client);
        assertThat(db.queryForObject("SELECT COUNT(*) FROM registered_vehicles WHERE user_id=?", Integer.class, uid)).isZero();
    }

    @Test void ownedCarRequiresBrowserAndAppThenPersistsIdempotently() throws Exception {
        String login = account(), other = account();
        String state = start(login), code = callback(state);
        http.perform(get(BASE + "/callback").param("state", state).param("code", "temporary-code")).andExpect(status().isBadRequest());
        http.perform(get(BASE + "/vehicles").header("Authorization", "Bearer " + login)).andExpect(status().isConflict());
        confirm(other, code).andExpect(status().isUnprocessableEntity());
        String uid = (String) store.authenticate(login).get("id");
        var session = db.queryForMap("SELECT access_cipher,confirm_hash,state_hash FROM hyundai_owner_sessions WHERE user_id=?", uid);
        assertThat(session.values()).doesNotContain("synthetic-owner-access", code, state);
        confirm(login, code).andExpect(status().isOk());
        confirm(login, code).andExpect(status().isUnprocessableEntity());
        String list = http.perform(get(BASE + "/vehicles").header("Authorization", "Bearer " + login))
                .andExpect(status().isOk()).andExpect(jsonPath("$.vehicles[0].name").value("내 차")).andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        assertThat(list).doesNotContain(CAR.providerId(), "synthetic-owner-access");
        String id = json.readTree(list).path("vehicles").get(0).path("id").textValue();
        String path = BASE + "/vehicles/" + id + "/import";
        http.perform(post(path).header("Authorization", "Bearer " + other)).andExpect(status().isConflict());
        confirm(other, callback(start(other))).andExpect(status().isOk());
        http.perform(post(path).header("Authorization", "Bearer " + other)).andExpect(status().isNotFound());
        for (int i = 0; i < 2; i++) http.perform(post(path).header("Authorization", "Bearer " + login))
                .andExpect(status().isOk()).andExpect(jsonPath("$.vehicle.id").value(id))
                .andExpect(jsonPath("$.vehicle.odometerKm").value(19254.5)).andExpect(jsonPath("$.vehicle.modelYear").doesNotExist());
        assertThat(db.queryForObject("SELECT COUNT(*) FROM registered_vehicles WHERE user_id=?", Integer.class, uid)).isEqualTo(1);
        db.update("UPDATE hyundai_owner_sessions SET expires_at=0 WHERE user_id=?", uid);
        http.perform(get(BASE + "/vehicles").header("Authorization", "Bearer " + login)).andExpect(status().isConflict());
    }
    @Test void replacedStateAndFiveIncorrectCodesRequireFreshLogin() throws Exception {
        String login = account(), old = start(login), next = start(login);
        http.perform(get(BASE + "/callback").param("state", old).param("code", "temporary-code")).andExpect(status().isBadRequest());
        String code = callback(next);
        String wrong = code.equals("00000000") ? "00000001" : "00000000";
        for (int i = 0; i < 5; i++) confirm(login, wrong).andExpect(status().isUnprocessableEntity());
        confirm(login, code).andExpect(status().isUnprocessableEntity());
    }
    @Test void termsReturnIsSingleUseAndRechecksVehicleConsent() throws Exception {
        String login = account();
        String state = start(login);
        String next = consentForm(state);
        verify(client,never()).cars(anyString());
        http.perform(get(BASE + "/callback").param("?state", next).param("userId", "owner")).andExpect(status().isOk());
        http.perform(get(BASE + "/callback").param("state", next).param("userId", "owner")).andExpect(status().isBadRequest());
        verify(client).cars("synthetic-owner-access");
    }
}
