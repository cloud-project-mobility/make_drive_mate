package com.drivemate.api.providers;

import static com.drivemate.api.providers.ProviderSupport.*;
import com.drivemate.api.ApiException;
import com.drivemate.api.Auth;
import com.drivemate.api.HyundaiMockPolicy;
import com.drivemate.api.HyundaiSampleService;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.Callable;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class ProviderController {
    private final Auth auth;
    private final ProviderSettings settings;
    private final KakaoProvider kakao;
    private final GoogleCalendarProvider calendar;
    private final GoogleIntegration google;
    private final HyundaiProvider hyundai;
    @org.springframework.beans.factory.annotation.Autowired private HyundaiMockPolicy hyundaiMockPolicy;
    @org.springframework.beans.factory.annotation.Autowired private HyundaiSampleService hyundaiSamples;
    @org.springframework.beans.factory.annotation.Autowired private GoogleLoginService googleLogin;
    public ProviderController(Auth auth, ProviderSettings settings, KakaoProvider kakao, GoogleCalendarProvider calendar, GoogleIntegration google, HyundaiProvider hyundai) {
        this.auth = auth; this.settings = settings; this.kakao = kakao; this.calendar = calendar; this.google = google; this.hyundai = hyundai;
    }
    @GetMapping("/integrations") public Map<String, Object> integrations(HttpServletRequest request) {
        Map<String, Object> user = auth.require(request);
        String uid = (String) user.get("id"), mode = settings.mode();
        Map<String, Object> googleStatus = map("mode", mode); googleStatus.putAll(google.status(uid));
        Map<String, Object> hyundaiStatus = hyundai.status();
        if (hyundaiMockPolicy.eligible(user)) {
            hyundaiStatus = hyundaiSamples.integrationStatus(uid);
        }
        return map("provider_mode", mode, "providers", map(
            "kakao", kakao.status(), "google_calendar", googleStatus, "hyundai", hyundaiStatus),
            "notice", mode.equals("mock") ? "예시 모드는 외부 API 연결이나 실제 계정 인증을 뜻하지 않습니다."
                : "서버 설정, Google 로그인, 캘린더 동의와 실제 조회 성공은 각각 확인합니다.");
    }
    @PostMapping("/integrations/google/authorize") public Map<String, Object> authorize(HttpServletRequest request) {
        return google.authorize((String) auth.requireProvider(request).get("id"));
    }
    @DeleteMapping("/integrations/google") public Map<String, Object> disconnect(HttpServletRequest request) {
        return google.disconnect((String) auth.require(request).get("id"));
    }
    @GetMapping(value = "/integrations/google/callback", produces = "text/html;charset=UTF-8")
    public ResponseEntity<String> callback(@RequestParam(name = "state", required = false) String state,
            @RequestParam(name = "code", required = false) String code, @RequestParam(name = "error", required = false) String error,
            @CookieValue(name = "drivemate_google_binding", required = false) String browserBinding) {
        try {
            if (state != null && state.length() > 256 || code != null && code.length() > 4096 || error != null && error.length() > 256) throw invalid();
            if (googleLogin != null && googleLogin.ownsState(state)) {
                String returnCode = googleLogin.callback(state, code, error, browserBinding);
                return callbackPage(200, "Google 로그인 완료", "DriveMate로 돌아가면 계정 프로필과 승인한 캘린더 연결 상태를 확인할 수 있어요.", returnCode);
            }
            google.callback(state, code, error);
            return callbackPage(200, "Google 캘린더 연결 완료", "DriveMate로 돌아가 연결 상태를 확인하고 일정을 불러와 주세요.");
        } catch (ApiException failure) {
            return callbackPage(failure.status(), "Google 연결을 완료하지 못했어요", failure.getMessage());
        } catch (ProviderException failure) {
            return callbackPage(failure.status(), "Google 연결을 완료하지 못했어요", failure.getMessage());
        }
    }
    // Never echo callback parameters, tokens, or provider response bodies into the browser.
    private static ResponseEntity<String> callbackPage(int status, String title, String message) {
        return callbackPage(status, title, message, null);
    }
    private static ResponseEntity<String> callbackPage(int status, String title, String message, String returnCode) {
        String appReturn = returnCode == null ? "drivemate://" : "drivemate://google-return?code=" + ProviderHttp.encode(returnCode);
        return ResponseEntity.status(status).header("Referrer-Policy", "no-referrer")
            .header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
            .header("X-Content-Type-Options", "nosniff").header("Cache-Control", "no-store")
            .body("<!doctype html><html lang=\"ko\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<title>DriveMate Google 연결</title><body><main><h1>" + html(title) + "</h1><p>" + html(message)
                + "</p><p>이 창을 닫고 기존 DriveMate 화면으로 돌아가 주세요. 연결을 취소했거나 만료된 경우 다시 연결할 수 있어요.</p>"
                + "<p><a href=\"" + html(appReturn) + "\">DriveMate 앱으로 돌아가기</a></p><p>캘린더는 동의한 경우에만 일정 읽기 전용으로 연결돼요.</p></main></body></html>");
    }
    private static String html(String value) {
        return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
    }
    @GetMapping("/places") public Map<String, Object> places(@RequestParam(name = "q") String query, HttpServletRequest request) {
        auth.requireProvider(request);
        if (query.isBlank() || query.length() > 160) throw new ApiException("invalid_query", "검색할 장소를 입력해 주세요.", 422);
        return kakao.search(query);
    }
    @PostMapping("/routes") public Callable<Map<String, Object>> route(@RequestBody JsonNode body, HttpServletRequest request) {
        auth.requireProvider(request);
        try {
            if (!body.isObject()) throw new IllegalArgumentException();
            Set<String> allowed = Set.of("origin", "destination", "arrival_at", "walk_minutes", "buffer_minutes", "planning");
            body.fieldNames().forEachRemaining(name -> { if (!allowed.contains(name)) throw new IllegalArgumentException(); });
            Map<String, Object> origin = point(body.get("origin")), destination = point(body.get("destination"));
            OffsetDateTime arrival = timestamp(text(body.get("arrival_at"), 100, false));
            double walk = body.has("walk_minutes") ? number(body.get("walk_minutes"), false) : 10;
            double buffer = body.has("buffer_minutes") ? number(body.get("buffer_minutes"), false) : 10;
            if (walk < 0 || walk > 180 || buffer < 0 || buffer > 180) throw new IllegalArgumentException();
            if (body.has("planning") && !body.get("planning").isBoolean()) throw new IllegalArgumentException();
            return () -> calculateRoute(origin, destination, arrival, walk, buffer, body.path("planning").asBoolean());
        } catch (IllegalArgumentException | DateTimeException | ArithmeticException | NullPointerException error) { throw invalid(); }
    }
    private Map<String, Object> calculateRoute(Map<String, Object> origin, Map<String, Object> destination,
                                              OffsetDateTime arrival, double walk, double buffer, boolean planning) {
        try {
            Map<String, Object> result = planning
                ? kakao.plannedRoute(origin, destination, arrival.toInstant(), Math.round((walk + buffer) * 60))
                : kakao.route(origin, destination);
            long drivingSeconds = ((Number) result.get("duration_s")).longValue();
            OffsetDateTime departure = arrival.minusSeconds(drivingSeconds).minusNanos(Math.round(60 * (walk + buffer) * 1_000_000_000));
            if (departure.getYear() < 1 || departure.getYear() > 9999) throw new IllegalArgumentException();
            Instant computed = Instant.now();
            result.putAll(map("arrival_at", arrival.format(DateTimeFormatter.ISO_OFFSET_DATE_TIME), "departure_at", departure.format(DateTimeFormatter.ISO_OFFSET_DATE_TIME),
                "computed_at", computed.toString(), "expires_at", computed.plusSeconds(300).toString(), "walk_minutes", walk, "buffer_minutes", buffer));
            return result;
        } catch (IllegalArgumentException | DateTimeException | ArithmeticException | NullPointerException error) { throw invalid(); }
    }
    private static Map<String, Object> point(JsonNode value) {
        if (value == null || !value.isObject() || value.size() != 2 || !value.has("longitude") || !value.has("latitude")) throw new IllegalArgumentException();
        return KakaoProvider.coordinate(number(value.get("longitude"), false), number(value.get("latitude"), false));
    }
    @GetMapping("/calendar/events") public Map<String, Object> events(@RequestParam(name = "time_min", required = false) String minimum,
            @RequestParam(name = "time_max", required = false) String maximum, HttpServletRequest request) {
        String uid = (String) auth.requireProvider(request).get("id");
        try {
            OffsetDateTime start = minimum == null ? OffsetDateTime.now(ZoneOffset.UTC) : timestamp(minimum);
            OffsetDateTime end = maximum == null ? start.plusDays(30) : timestamp(maximum);
            Duration span = Duration.between(start.toInstant(), end.toInstant());
            if (span.isNegative() || span.isZero() || span.compareTo(Duration.ofDays(90)) > 0 || end.getYear() > 9999 || start.getYear() < 1) throw new IllegalArgumentException();
            return settings.mode().equals("live") ? google.listEvents(uid, start, end) : calendar.listEvents(settings.mode(), null, start, end);
        } catch (IllegalArgumentException | DateTimeException error) { throw new ApiException("invalid_window", "일정 조회 기간은 시간대를 포함한 90일 이내여야 해요.", 422); }
    }
    @GetMapping("/vehicles/status") public Map<String, Object> vehicleStatus(@RequestParam(name = "powertrain", defaultValue = "EV") String powertrain, HttpServletRequest request) {
        Map<String, Object> user = auth.requireProvider(request);
        if (!Set.of("ICE", "HYB", "EV").contains(powertrain)) throw invalid();
        if (hyundaiMockPolicy.eligible(user)) return hyundaiSamples.vehicleStatus((String) user.get("id"));
        return hyundai.vehicleStatus(powertrain);
    }
    private static ApiException invalid() { return new ApiException("invalid_request", "입력 형식과 범위를 확인해 주세요.", 422); }
}
