package com.drivemate.api;

import com.drivemate.api.providers.ProviderSettings;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.net.URI;
import java.time.Instant;
import java.util.Map;
import java.util.Set;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** A same-origin HttpOnly cookie on web, an OS-protected bearer on native.
 * Cookies are accepted only at this explicit JSON endpoint, never by ordinary APIs. */
@RestController
@RequestMapping("/api/v1/auth/session")
public class PersistentSessionController {
    private final Store store;
    private final Auth auth;
    private final ProviderSettings settings;
    public PersistentSessionController(Store store, Auth auth, ProviderSettings settings) {
        this.store = store; this.auth = auth; this.settings = settings;
    }

    @PostMapping(value="/remember", consumes="application/json")
    public ResponseEntity<?> remember(@RequestBody JsonNode body, HttpServletRequest request) {
        SnapshotValidator.fields(body, Set.of("platform"), Set.of());
        String platform = SnapshotValidator.text(body, "platform", 16);
        if (!Set.of("web", "native").contains(platform)) throw ApiException.invalid();
        boolean web = "web".equals(platform);
        if (web) requireOrigin(request);
        return response(store.persistentGoogleSession(auth.token(request), true), web);
    }

    @PostMapping(value="/resume", consumes="application/json")
    public ResponseEntity<?> resume(@RequestBody JsonNode body, HttpServletRequest request,
            @CookieValue(name="drivemate_session", required=false) String cookie) {
        SnapshotValidator.fields(body, Set.of(), Set.of());
        boolean web = request.getHeader("Authorization") == null;
        String token;
        if (web) {
            requireOrigin(request);
            if (cookie == null || !cookie.matches("[A-Za-z0-9_-]{43}"))
                throw new ApiException("unauthorized", "저장된 로그인이 없어요.", 401);
            token = cookie;
        } else token = auth.token(request);
        return response(store.persistentGoogleSession(token, false), web);
    }

    private void requireOrigin(HttpServletRequest request) {
        String expected;
        try {
            URI uri = URI.create(settings.googleRedirectUri());
            expected = uri.getScheme() + "://" + uri.getRawAuthority();
        } catch (IllegalArgumentException error) { expected = ""; }
        if (expected.isEmpty() || !expected.equals(request.getHeader("Origin")))
            throw new ApiException("session_origin_mismatch", "앱 주소에서 다시 로그인해 주세요.", 403);
    }

    private ResponseEntity<?> response(Map<String, Object> session, boolean web) {
        var response = ResponseEntity.ok().header("Cache-Control", "no-store").header("Pragma", "no-cache");
        if (web) {
            long seconds = Math.max(0, (Instant.parse((String) session.get("expires_at")).toEpochMilli()
                    - System.currentTimeMillis()) / 1000);
            response.header("Set-Cookie", ResponseCookie.from("drivemate_session", (String) session.get("access_token"))
                    .httpOnly(true).secure(settings.googleRedirectUri().startsWith("https://"))
                    .sameSite("Lax").path("/api/v1/auth/session").maxAge(seconds).build().toString());
        }
        return response.body(session);
    }
}
