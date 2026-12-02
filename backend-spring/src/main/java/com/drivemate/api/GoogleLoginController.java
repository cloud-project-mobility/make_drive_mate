package com.drivemate.api;

import com.drivemate.api.providers.GoogleLoginService;
import com.drivemate.api.providers.ProviderSettings;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.Set;
import org.springframework.http.ResponseEntity;
import org.springframework.http.ResponseCookie;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/auth/google")
public class GoogleLoginController {
    private final GoogleLoginService google;
    private final Store store;
    private final Auth auth;
    private final ProviderSettings settings;
    public GoogleLoginController(GoogleLoginService google, Store store, Auth auth, ProviderSettings settings) { this.google = google; this.store = store; this.auth = auth; this.settings = settings; }
    @GetMapping("/status") public ResponseEntity<?> status() { return response(Map.of("configured", google.configured())); }
    @PostMapping("/start") public ResponseEntity<?> start(@RequestBody JsonNode body, HttpServletRequest request) {
        limit(request); return startResponse(body, null);
    }
    @PostMapping("/link/start") public ResponseEntity<?> link(@RequestBody JsonNode body, HttpServletRequest request) {
        limit(request); return startResponse(body, auth.requireSession(request));
    }
    @PostMapping("/complete") public ResponseEntity<?> complete(@RequestBody JsonNode body,
            @CookieValue(name="drivemate_google_binding", required=false) String binding) {
        SnapshotValidator.fields(body, Set.of("login_ticket"), Set.of("return_code"));
        return response(google.complete(SnapshotValidator.text(body, "login_ticket", 256), binding,
                body.has("return_code") ? SnapshotValidator.text(body, "return_code", 256) : null));
    }
    private ResponseEntity<?> startResponse(JsonNode body, Store.SessionIdentity target) {
        SnapshotValidator.fields(body, Set.of(), Set.of("platform"));
        String platform = body.has("platform") ? SnapshotValidator.text(body, "platform", 16) : "web";
        byte[] bytes = new byte[32]; new java.security.SecureRandom().nextBytes(bytes);
        String binding = "web".equals(platform) ? java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(bytes) : null;
        Map<String, Object> result = google.start(target, platform, binding);
        ResponseEntity.BodyBuilder response = ResponseEntity.ok().header("Cache-Control", "no-store").header("Pragma", "no-cache");
        if (binding != null) response.header("Set-Cookie", ResponseCookie.from("drivemate_google_binding", binding).httpOnly(true)
                .secure(settings.googleRedirectUri().startsWith("https://")).sameSite("Lax").path("/api/v1").maxAge(600).build().toString());
        return response.body(result);
    }
    private void limit(HttpServletRequest request) { store.rateLimit("google-login-ip:" + Store.digest(request.getRemoteAddr()), 30, 60); }
    private static ResponseEntity<?> response(Object value) { return ResponseEntity.ok().header("Cache-Control", "no-store").header("Pragma", "no-cache").body(value); }
}
