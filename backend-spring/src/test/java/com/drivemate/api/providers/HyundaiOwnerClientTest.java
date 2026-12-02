package com.drivemate.api.providers;

import com.drivemate.api.ApiException;
import com.drivemate.api.AppSettings;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import static org.assertj.core.api.Assertions.*;

class HyundaiOwnerClientTest {
    private final ObjectMapper json = new ObjectMapper();
    private final MockEnvironment env = new MockEnvironment().withProperty("DRIVEMATE_HYUNDAI_OWNER_ENABLED", "true")
            .withProperty("HYUNDAI_CLIENT_ID", "test-client").withProperty("HYUNDAI_CLIENT_SECRET", "synthetic-fixture")
            .withProperty("HYUNDAI_TOKEN_ENCRYPTION_KEY", Base64.getUrlEncoder().encodeToString(new byte[32]))
            .withProperty("HYUNDAI_REDIRECT_URI", "https://app.example.test/api/v1/integrations/hyundai/callback");
    private HyundaiOwnerClient client(ProviderHttp.Transport transport) {
        return client("live", transport);
    }
    private HyundaiOwnerClient client(String mode, ProviderHttp.Transport transport) {
        var settings = new ProviderSettings(new AppSettings(mode, 12, "https://app.example.test"), env);
        return new HyundaiOwnerClient(env, settings, new ProviderHttp(json, transport), json);
    }

    @Test void usesProductionAccountOAuthAndAuthorizedCarEndpointsOnly() {
        var client = client(request -> {
            var uri = request.uri();
            if (uri.toString().equals(HyundaiOwnerClient.TOKEN)) {
                assertThat(request.method()).isEqualTo("POST");
                assertThat(request.headers().firstValue("Authorization").orElseThrow()).startsWith("Basic ");
                return new ProviderHttp.Reply(200, json.writeValueAsBytes(Map.of("access_token","synthetic-grant","expires_in",3600)), null);
            }
            assertThat(uri.toString()).isEqualTo(HyundaiOwnerClient.CARS);
            assertThat(request.headers().firstValue("Authorization")).contains("Bearer synthetic-grant");
            return new ProviderHttp.Reply(200, json.writeValueAsBytes(Map.of("cars", java.util.List.of(Map.of("carId","abc-123",
                    "carSellname","코나","carType","HEV","carNickname","내 차")))), null);
        });
        assertThat(client.configured()).isTrue();
        assertThat(client.authorize("state")).startsWith("https://prd.kr-ccapi.hyundai.com/api/v1/user/oauth2/authorize?");
        var access = client.exchange("temporary-code");
        assertThat(access.lifetimeSeconds()).isEqualTo(600);
        assertThat(client.cars(access.value())).containsExactly(new HyundaiOwnerClient.Car("abc-123","내 차","코나","HYB"));
    }
    @Test void explicitOwnerConfigIsIndependentOfKakaoButRespectsGlobalDisconnection() {
        ProviderHttp.Transport noHttp = req -> { throw new AssertionError(); };
        assertThat(client("mock", noHttp).configured()).isTrue();
        assertThat(client("disconnected", noHttp).configured()).isFalse();
        env.setProperty("DRIVEMATE_HYUNDAI_OWNER_ENABLED","false");
        assertThat(client("live", noHttp).configured()).isFalse();
    }
    @Test void listDistinguishesNoCarMissingAgreementAndServiceApproval() {
        var empty = client(req -> new ProviderHttp.Reply(404, "{\"errCode\":\"4045\"}".getBytes(StandardCharsets.UTF_8), null));
        assertThat(empty.cars("fixture")).isEmpty();
        for (var error : Map.of("5005","hyundai_agreement_required","4014","hyundai_approval_required").entrySet()) {
            var rejected = client(req -> new ProviderHttp.Reply(403, json.writeValueAsBytes(Map.of("errCode",error.getKey())), null));
            assertThatThrownBy(() -> rejected.cars("fixture")).isInstanceOf(ApiException.class)
                    .extracting(e -> ((ApiException)e).code()).isEqualTo(error.getValue());
        }
    }
}
