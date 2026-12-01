package com.drivemate.api;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.support.ServletUriComponentsBuilder;

@RestController
@RequestMapping("/api/v1/location")
public class LocationController {
    private final Auth auth;
    private final LocationOrigin origins;
    private final LocationRelay relay;
    private final AppSettings settings;

    public LocationController(Auth auth, LocationOrigin origins, LocationRelay relay, AppSettings settings) {
        this.auth = auth;
        this.origins = origins;
        this.relay = relay;
        this.settings = settings;
    }

    @PostMapping("/ticket")
    public Map<String, String> ticket(HttpServletRequest request) {
        Store.SessionIdentity identity = auth.requireSession(request);
        if (!settings.locationRelayEnabled()) {
            throw new ApiException("location_relay_unavailable", "이 서버에서는 기기 간 위치 공유를 지원하지 않아요.", 503);
        }
        String origin = origins.require(request.getHeader("Origin"), ServletUriComponentsBuilder.fromRequest(request).build().toUri());
        return relay.issueTicket(identity, origin);
    }
}
