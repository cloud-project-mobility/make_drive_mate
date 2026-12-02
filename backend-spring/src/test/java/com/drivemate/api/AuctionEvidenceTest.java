package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class AuctionEvidenceTest {
    private final ObjectMapper json = new ObjectMapper();
    private ObjectNode input() throws Exception {
        return (ObjectNode) json.readTree("""
          {"vehicle":{"make":"현대","model":"그랜저","model_year":2023,"age_years":3,
          "odometer_km":120000,"fuel":"하이브리드"},"monthly_upkeep_krw":300000}
          """);
    }
    @Test void validatesConfirmedInputsAndRejectsClientPriceOrLegacyTargets() throws Exception {
        AuctionEvidenceService.validate(input());
        for (String key : new String[]{"prediction_krw", "use_llm", "holding_criteria"}) {
            ObjectNode value = input(); value.put(key, 1);
            assertThrows(ApiException.class, () -> AuctionEvidenceService.validate(value));
        }
        ObjectNode missing = input(); ((ObjectNode) missing.get("vehicle")).remove("model_year");
        assertThrows(ApiException.class, () -> AuctionEvidenceService.validate(missing));
        ObjectNode request = json.createObjectNode();
        request.put("question", "실제 사례를 설명해줘");
        request.set("context", json.readTree("{\"demo\":false,\"vehicle\":null,\"maintenance\":[],\"next_plan\":null}"));
        request.set("auction_analysis", input());
        AssistantService.validate(request);
        request.set("analysis", input());
        assertThrows(ApiException.class, () -> AssistantService.validate(request));
    }
    @Test void requiresAuthenticationBeforeLookingAtCases() throws Exception {
        Auth auth = mock(Auth.class);
        Store store = mock(Store.class);
        AuctionEvidenceService service = mock(AuctionEvidenceService.class);
        HttpServletRequest http = mock(HttpServletRequest.class);
        when(auth.require(http)).thenThrow(new ApiException("unauthorized", "login", 401));
        AuctionEvidenceController controller = new AuctionEvidenceController(auth, store, service);
        try { assertThrows(ApiException.class, () -> controller.query(input(), http)); }
        finally { controller.close(); }
        verifyNoInteractions(store, service);
    }
    @Test void missingDatabaseDoesNotInvokeModelOrFabricatePrices() throws Exception {
        try (var service = new AuctionEvidenceService(json, "unused", "unused", "", "")) {
            assertEquals("auction_unavailable", assertThrows(ApiException.class, () -> service.query(input())).code());
        }
    }
}
