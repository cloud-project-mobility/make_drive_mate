package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:locationoff;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "DRIVEMATE_LOCATION_RELAY_ENABLED=false"
})
@AutoConfigureMockMvc
class LocationRelayDisabledTest {
    @Autowired MockMvc http;
    @Autowired ObjectMapper json;

    @Test void disabledDeploymentStillAuthenticatesAndIssuesNoTicket() throws Exception {
        http.perform(get("/api/v1/health")).andExpect(status().isOk())
                .andExpect(jsonPath("$.location_relay_enabled").value(false));
        http.perform(post("/api/v1/location/ticket")).andExpect(status().isUnauthorized());
        var account = http.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"relay@example.test\",\"password\":\"location-test-password\"}"))
                .andExpect(status().isCreated()).andReturn();
        String token = json.readTree(account.getResponse().getContentAsString()).get("access_token").asText();
        http.perform(post("/api/v1/location/ticket").header("Authorization", "Bearer " + token)
                .header("Origin", "http://localhost:8081")).andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.error.code").value("location_relay_unavailable"))
                .andExpect(jsonPath("$.ticket").doesNotExist());
        http.perform(get("/api/v1/location/stream").header("Connection", "Upgrade").header("Upgrade", "websocket"))
                .andExpect(status().isNotFound());
    }
}
