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
    private final AppSettings settings;
    private final HyundaiRegistrationMode registration;

    public HyundaiSampleController(Auth auth, HyundaiSampleService samples,
            AppSettings settings, HyundaiRegistrationMode registration) {
        this.auth = auth;
        this.samples = samples;
        this.settings = settings;
        this.registration = registration;
    }

    @GetMapping("/hyundai-registration")
    public Map<String, String> registration(HttpServletRequest request) {
        Map<String, Object> user = auth.require(request);
        return Map.of("mode", registration.forSession(user, settings.providerMode()));
    }

    @PostMapping("/hyundai-sample")
    public Map<String, Object> refresh(@RequestParam(name = "powertrain", required = false) String powertrain,
            @RequestBody(required = false) JsonNode body, HttpServletRequest request) {
        Map<String, Object> user = auth.requireProvider(request);
        String userId = (String) user.get("id");
        registration.requireSample(user, settings.providerMode());
        validateRequest(powertrain, body, request);
        return samples.refresh(userId, powertrain, body);
    }

    /** A manual button fetches provider data without creating or replacing a vehicle. */
    @PostMapping("/hyundai-sample/preview")
    public Map<String, Object> preview(@RequestParam(name = "powertrain", required = false) String powertrain,
            @RequestBody(required = false) JsonNode body, HttpServletRequest request) {
        Map<String, Object> user = auth.requireProvider(request);
        registration.requireSample(user, settings.providerMode());
        if (body != null) throw ApiException.invalid();
        validateRequest(powertrain, null, request);
        return samples.previewRegistration((String) user.get("id"), powertrain);
    }

    private static void validateRequest(String powertrain, JsonNode body, HttpServletRequest request) {
        if (powertrain == null || !Set.of("ICE", "HYB", "EV").contains(powertrain)
                || !request.getParameterMap().keySet().equals(Set.of("powertrain"))) throw ApiException.invalid();
        if (body == null) return;
        SnapshotValidator.fields(body, Set.of(), Set.of("name", "model", "catalogId", "manufacturer", "modelName", "modelYear", "fuel"));
        for (String key : Set.of("name", "model", "catalogId", "manufacturer", "modelName", "fuel")) {
            if (body.has(key)) {
                String value = SnapshotValidator.text(body, key, key.equals("name") ? 60 : 100);
                if (value.chars().anyMatch(character -> character < 32)) throw ApiException.invalid();
            }
        }
        SnapshotValidator.validateVehicleDetails(body);
    }

    @GetMapping("/hyundai-sample")
    public Map<String, Object> get(HttpServletRequest request) {
        Map<String, Object> user = auth.require(request);
        String userId = (String) user.get("id");
        registration.requireSample(user, settings.providerMode());
        return samples.get(userId);
    }
}
