package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.Set;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/vehicles")
public class HyundaiSampleController {
    private final Auth auth;
    private final HyundaiSampleService samples;
    private final HyundaiMockPolicy policy;
    private final AppSettings settings;
    private final HyundaiRegistrationMode registration;

    public HyundaiSampleController(Auth auth, HyundaiSampleService samples, HyundaiMockPolicy policy,
            AppSettings settings, HyundaiRegistrationMode registration) {
        this.auth = auth;
        this.samples = samples;
        this.policy = policy;
        this.settings = settings;
        this.registration = registration;
    }

    @GetMapping("/hyundai-registration")
    public Map<String, String> registration(HttpServletRequest request) {
        String userId = (String) auth.require(request).get("id");
        return Map.of("mode", registration.isMockOnly(userId) ? "mock" : registration.isSample(userId) ? "sample" : "owner");
    }

    @PostMapping("/hyundai-sample")
    public Map<String, Object> refresh(@RequestParam(name = "powertrain", required = false) String powertrain,
            @RequestBody(required = false) JsonNode body, HttpServletRequest request) {
        Map<String, Object> user = auth.requireProvider(request);
        policy.requireOfficialSampleAccess(user, settings.providerMode());
        String userId = (String) user.get("id");
        registration.requireSample(userId);
        if (body != null || powertrain == null || !Set.of("ICE", "HYB", "EV").contains(powertrain)) throw ApiException.invalid();
        return samples.refresh(userId, powertrain);
    }

    @GetMapping("/hyundai-sample")
    public Map<String, Object> get(HttpServletRequest request) {
        Map<String, Object> user = auth.require(request);
        policy.requireOfficialSampleAccess(user, settings.providerMode());
        String userId = (String) user.get("id");
        registration.requireSample(userId);
        return samples.get(userId);
    }
}
