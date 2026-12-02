package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class AuctionEvidenceController {
    private final Auth auth;
    private final Store store;
    private final AuctionEvidenceService evidence;
    private final AnalysisGroup group = new AnalysisGroup("auction_evidence", 2);
    public AuctionEvidenceController(Auth auth, Store store, AuctionEvidenceService evidence) {
        this.auth = auth;
        this.store = store;
        this.evidence = evidence;
    }
    @PostMapping("/api/v1/auction/evidence")
    public JsonNode query(@RequestBody JsonNode request, HttpServletRequest http) {
        String userId = (String) auth.require(http).get("id");
        AuctionEvidenceService.validate(request);
        store.rateLimit("auction_evidence:" + userId, 12, 60);
        return group.run(userId, request, () -> evidence.query(request));
    }
    @jakarta.annotation.PreDestroy void close() { group.close(); }
}
