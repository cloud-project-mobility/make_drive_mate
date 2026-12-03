package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.Cookie;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = {"spring.datasource.url=jdbc:h2:mem:googleapi;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "DRIVEMATE_PROVIDER_MODE=live", "DRIVEMATE_GOOGLE_CLIENT_ID=synthetic-client", "DRIVEMATE_GOOGLE_CLIENT_SECRET=synthetic-secret",
        "DRIVEMATE_GOOGLE_REDIRECT_URI=https://example.test/api/v1/integrations/google/callback",
        "DRIVEMATE_TOKEN_ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="})
@AutoConfigureMockMvc
class GoogleLoginApiTest {
    @Autowired Store store;
    @org.springframework.test.context.bean.override.mockito.MockitoSpyBean
    com.drivemate.api.providers.GoogleOAuthClient oauth;
    @Autowired MockMvc http;
    @Autowired ObjectMapper json;
    @Test void cookieBoundApiAndCallbackNeverExposeProviderParameters() throws Exception {
        var start = http.perform(post("/api/v1/auth/google/start").contentType(MediaType.APPLICATION_JSON).content("{\"platform\":\"web\"}"))
                .andExpect(status().isOk()).andExpect(header().string("Cache-Control", "no-store")).andReturn().getResponse();
        assertThat(start.getHeader("Set-Cookie")).contains("HttpOnly", "Secure", "SameSite=Lax", "Path=/api/v1");
        Cookie cookie = start.getCookie("drivemate_google_binding");
        var body = json.readTree(start.getContentAsString());
        String ticket = body.get("login_ticket").asText();
        String state = Arrays.stream(URI.create(body.get("authorization_url").asText()).getRawQuery().split("&"))
                .filter(pair -> pair.startsWith("state=")).map(pair -> URLDecoder.decode(pair.substring(6), StandardCharsets.UTF_8)).findFirst().orElseThrow();
        http.perform(post("/api/v1/auth/google/complete").contentType(MediaType.APPLICATION_JSON).content("{\"login_ticket\":\"" + ticket + "\"}"))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.error.code").value("google_browser_mismatch"));
        http.perform(post("/api/v1/auth/google/complete").cookie(cookie).contentType(MediaType.APPLICATION_JSON).content("{\"login_ticket\":\"" + ticket + "\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("pending"));
        http.perform(get("/api/v1/integrations/google/callback").param("state", state).param("code", "private-provider-code"))
                .andExpect(status().isConflict());
        var denied = http.perform(get("/api/v1/integrations/google/callback").cookie(cookie).param("state", state).param("error", "private-provider-error"))
                .andExpect(status().isBadRequest()).andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(header().string("Referrer-Policy", "no-referrer")).andReturn().getResponse().getContentAsString();
        assertThat(denied).doesNotContain(state, ticket, "private-provider-error", "synthetic-secret");
    }
    @Test void accountCanStartLinkingAndExplicitlyConnectAndDisconnectCalendar() throws Exception {
        String bearer = "Bearer " + store.register("calendar-fixture@example.test", "account-test-password").get("access_token");
        http.perform(get("/api/v1/auth/google/status")).andExpect(status().isOk()).andExpect(jsonPath("$.configured").value(true));
        http.perform(post("/api/v1/auth/google/link/start").header("Authorization", bearer)
                .contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isOk())
                .andExpect(jsonPath("$.login_ticket").isString());
        var start = http.perform(post("/api/v1/integrations/google/authorize").header("Authorization", bearer))
                .andExpect(status().isOk()).andReturn().getResponse();
        String state = org.springframework.web.util.UriComponentsBuilder
                .fromUriString(json.readTree(start.getContentAsString()).get("authorization_url").asText())
                .build().getQueryParams().getFirst("state");
        var tokens = new com.drivemate.api.providers.GoogleOAuthClient.Tokens("fixture-access", "fixture-refresh",
                java.time.Instant.now().plusSeconds(3600).toString(), null);
        org.mockito.Mockito.doReturn(tokens).when(oauth).exchange(org.mockito.ArgumentMatchers.eq("fixture-code"),
                org.mockito.ArgumentMatchers.anyString());
        org.mockito.Mockito.doNothing().when(oauth).revoke("fixture-refresh");
        http.perform(get("/api/v1/integrations/google/callback").param("state", state).param("code", "fixture-code"))
                .andExpect(status().isOk());
        http.perform(delete("/api/v1/integrations/google").header("Authorization", bearer)).andExpect(status().isOk())
                .andExpect(jsonPath("$.connected").value(false)).andExpect(jsonPath("$.provider_revoked").value(true));
    }

    @Test void googleCorsAllowsOnlyConfiguredOriginAndNativeStartDoesNotSetCookie() throws Exception {
        http.perform(options("/api/v1/auth/google/start").header("Origin", "http://localhost:8081")
                .header("Access-Control-Request-Method", "POST").header("Access-Control-Request-Headers", "Content-Type"))
                .andExpect(status().isOk()).andExpect(header().string("Access-Control-Allow-Credentials", "true"));
        http.perform(options("/api/v1/auth/google/start").header("Origin", "https://untrusted.example")
                .header("Access-Control-Request-Method", "POST")).andExpect(status().isForbidden());
        http.perform(post("/api/v1/auth/google/start").contentType(MediaType.APPLICATION_JSON).content("{\"platform\":\"native\"}"))
                .andExpect(status().isOk()).andExpect(header().doesNotExist("Set-Cookie"));
    }
}
