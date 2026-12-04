package com.drivemate.api;

import jakarta.servlet.http.HttpServletRequest;
import java.net.URI;
import java.util.Map;
import java.util.Set;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/auth/session")
class SessionController {
    private static final String COOKIE = "drivemate_session";
    private final Store store;
    private final Auth auth;

    SessionController(Store store, Auth auth) {
        this.store = store;
        this.auth = auth;
    }

    // Each browser storage location holds only one part of the existing 256-bit random token.
    @PostMapping("/bind")
    ResponseEntity<Map<String, String>> bind(HttpServletRequest request) {
        String token = auth.token(request);
        var session = store.activeSession(token);
        String origin = request.getHeader(HttpHeaders.ORIGIN);
        if (origin == null) throw ApiException.invalid();
        URI uri = URI.create(origin);
        boolean secure = "https".equals(uri.getScheme());
        if (!secure && !("http".equals(uri.getScheme()) && uri.getHost() != null
                && Set.of("127.0.0.1", "localhost", "[::1]").contains(uri.getHost())))
            throw ApiException.invalid();
        long retainUntil = session.absoluteExpiresAt() == null ? session.expiresAt() : session.absoluteExpiresAt();
        var cookie = ResponseCookie.from(COOKIE, token.substring(0, 22))
                .path("/api/v1/auth/session/resume").httpOnly(true).sameSite("Strict").secure(secure)
                .maxAge(Math.max(1, (retainUntil - System.currentTimeMillis()) / 1000)).build();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header(HttpHeaders.SET_COOKIE, cookie.toString())
                .body(Map.of("proof", token.substring(22)));
    }

    record Resume(String proof) {}

    @PostMapping("/resume")
    ResponseEntity<Map<String, Object>> resume(HttpServletRequest request,
            @CookieValue(name = COOKIE, defaultValue = "") String cookie,
            @RequestBody(required = false) Resume body) {
        String token;
        if (request.getHeader(HttpHeaders.AUTHORIZATION) != null) {
            token = auth.token(request);
        } else {
            if (body == null || body.proof() == null || !body.proof().matches("[A-Za-z0-9_-]{21}(?:\\.[0-9]{1,16})?")
                    || !cookie.matches("[A-Za-z0-9_-]{22}"))
                throw new ApiException("unauthorized", "다시 로그인해 주세요.", 401);
            token = cookie + body.proof();
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(store.activeSession(token).response(token));
    }
}
