package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/vehicles/hyundai-mock")
public class HyundaiMockController {
    private final Auth auth;
    private final HyundaiMockService mock;

    public HyundaiMockController(Auth auth, HyundaiMockService mock) { this.auth = auth; this.mock = mock; }

    @GetMapping("/status")
    public Map<String, Object> status(HttpServletRequest request) { return mock.status(auth.require(request)); }

    @GetMapping
    public Map<String, Object> get(HttpServletRequest request) { return mock.get(auth.require(request)); }

    @PostMapping
    public Map<String, Object> importVehicle(@RequestBody(required = false) JsonNode body, HttpServletRequest request) {
        Map<String, Object> user = auth.requireProvider(request);
        if (body != null || !request.getParameterMap().isEmpty()) throw ApiException.invalid();
        return mock.importVehicle(user);
    }
}
