package com.drivemate.api.providers;

import com.drivemate.api.ApiException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Service;

@Service
public class HyundaiOwnerClient {
    static final String AUTH = "https://prd.kr-ccapi.hyundai.com/api/v1/user/oauth2/authorize";
    static final String TOKEN = "https://prd.kr-ccapi.hyundai.com/api/v1/user/oauth2/token";
    static final String DATA = "https://dev.kr-ccapi.hyundai.com";
    static final String CARS = DATA + "/api/v1/car/profile/carlist";
    public static final String AGREEMENT = DATA + "/api/v1/car-service/terms/agreement";
    private final String clientId;
    private final String secret;
    private final URI callback;
    private final byte[] key;
    private final boolean enabled;
    private final ProviderSettings settings;
    private final ProviderHttp http;
    private final ObjectMapper mapper;

    public HyundaiOwnerClient(Environment env, ProviderSettings settings, ProviderHttp http, ObjectMapper mapper) {
        this.http = http;
        this.mapper = mapper;
        this.settings = settings;
        enabled = "true".equalsIgnoreCase(env.getProperty("DRIVEMATE_HYUNDAI_OWNER_ENABLED"));
        clientId = env.getProperty("HYUNDAI_CLIENT_ID", "").strip();
        secret = env.getProperty("HYUNDAI_CLIENT_SECRET", "").strip();
        callback = callback(env.getProperty("HYUNDAI_REDIRECT_URI", ""));
        byte[] decoded;
        try { decoded = Base64.getUrlDecoder().decode(env.getProperty("HYUNDAI_TOKEN_ENCRYPTION_KEY", "")); }
        catch (IllegalArgumentException e) { decoded = new byte[0]; }
        key = decoded;
    }

    private static URI callback(String text) {
        try {
            URI uri = URI.create(text);
            if ("https".equals(uri.getScheme()) && uri.getHost() != null && uri.getRawUserInfo() == null
                    && uri.getRawFragment() == null && uri.getRawQuery() == null && (uri.getPort() == -1 || uri.getPort() == 443)
                    && "/api/v1/integrations/hyundai/callback".equals(uri.getRawPath())) return uri;
        } catch (IllegalArgumentException invalid) { /* Unconfigured until a valid callback is supplied. */ }
        return null;
    }

    public boolean configured() {
        return enabled && !"disconnected".equals(settings.mode()) && !clientId.isBlank() && !secret.isBlank() && callback != null && key.length == 32;
    }
    public void requireConfigured() {
        if (!configured()) throw new ApiException("hyundai_owner_unconfigured", "서버의 현대 실차 연동 설정과 서비스 승인을 확인해 주세요. 차량을 직접 등록할 수 있어요.", 503);
    }
    public byte[] encryptionKey() { requireConfigured(); return key.clone(); }
    public String authorize(String state) {
        requireConfigured();
        return AUTH + "?" + ProviderHttp.form(Map.of("client_id", clientId, "response_type", "code", "redirect_uri", callback.toString(), "state", state));
    }

    public record Access(String value, long lifetimeSeconds) {
        @Override public String toString() { return "Hyundai access grant"; }
    }
    public record Car(String providerId, String name, String model, String powertrain) {}

    public Access exchange(String code) {
        String basic = Base64.getEncoder().encodeToString((clientId + ":" + secret).getBytes(StandardCharsets.UTF_8));
        ProviderHttp.Reply reply = http.hyundaiForm(TOKEN, Map.of("grant_type", "authorization_code", "code", code,
                "redirect_uri", callback.toString()), "Basic " + basic);
        JsonNode body = body(reply);
        String error = body.path("error").asText();
        if ("invalid_client".equals(error) || "unauthorized_client".equals(error)) throw configuration();
        if ("invalid_grant".equals(error) || "access_denied".equals(error)) throw consentRequired();
        String access = body.path("access_token").asText("");
        if (reply.status() != 200 || !error.isEmpty() || body.has("errCode") || !access.matches("[A-Za-z0-9._~+/=-]{1,8192}")) throw upstream();
        if (body.has("token_type") && !"Bearer".equalsIgnoreCase(body.path("token_type").asText())) throw upstream();
        // Hyundai marks expires_in optional. A short local bound still applies, and each
        // data request checks Hyundai's actual authorization.
        long ttl = body.has("expires_in") ? body.path("expires_in").asLong(0) : 600;
        if (ttl <= 0) throw upstream();
        return new Access(access, Math.min(600, ttl));
    }

    public List<Car> cars(String access) {
        ProviderHttp.Reply reply = http.hyundaiCars(access);
        JsonNode data = body(reply);
        String detail = data.path("errCode").asText();
        if ("4045".equals(detail) && reply.status() >= 400 && reply.status() < 500) return List.of();
        if ("5005".equals(detail)) throw agreementRequired();
        if ("4014".equals(detail) || "4016".equals(detail) || reply.status() == 403) throw configuration();
        if (reply.status() == 401) throw consentRequired();
        if (reply.status() != 200 || !detail.isEmpty() || !data.path("cars").isArray()) throw upstream();
        List<Car> cars = new ArrayList<>();
        var seen = new HashSet<String>();
        for (JsonNode item : data.get("cars")) {
            String id = item.path("carId").asText();
            if (!id.matches("[A-Za-z0-9_-]{1,128}") || !seen.add(id)) throw upstream();
            String model = text(item, "carSellname", 100);
            if (model.isEmpty()) model = text(item, "carName", 100);
            if (model.isEmpty()) throw upstream();
            String name = text(item, "carNickname", 60);
            if (name.isEmpty()) name = model.substring(0, Math.min(60, model.length()));
            String power = switch (item.path("carType").asText()) {
                case "EV" -> "EV";
                case "PHEV", "HEV" -> "HYB";
                case "GN" -> "ICE";
                default -> null;
            };
            cars.add(new Car(id, name, model, power));
        }
        return cars;
    }

    public double odometer(String access, Car car) {
        JsonNode data = http.get(DATA + "/api/v1/car/status/" + ProviderHttp.encode(car.providerId()) + "/odometer", Map.of(), "Bearer " + access);
        Number km = (Number) HyundaiProvider.normalizeOdometer(data, Instant.now()).get("odometer_km");
        if (km.doubleValue() > 2_000_000) throw upstream();
        return km.doubleValue();
    }

    private JsonNode body(ProviderHttp.Reply reply) {
        try {
            JsonNode node = mapper.readTree(reply.body());
            if (node != null && node.isObject()) return node;
        } catch (IOException malformed) { /* Return a sanitized error. */ }
        throw upstream();
    }
    private static String text(JsonNode item, String key, int limit) {
        if (!item.path(key).isTextual()) return "";
        String value = item.get(key).textValue().strip();
        return value.length() <= limit && value.chars().noneMatch(Character::isISOControl) ? value : "";
    }
    public static ApiException agreementRequired() {
        return new ApiException("hyundai_agreement_required", "현대 커넥티드 서비스의 제3자 정보 제공 동의가 필요합니다. 동의 상태를 확인하거나 차량을 직접 등록해 주세요.", 409);
    }
    public static ApiException consentRequired() {
        return new ApiException("hyundai_consent_required", "현대 계정으로 로그인하여 불러올 차량의 접근에 동의해 주세요.", 409);
    }
    private static ApiException configuration() {
        return new ApiException("hyundai_approval_required", "현대 개발자 콘솔에서 실차 서비스 승인, 이용 약관 및 차량 API 이용 권한을 확인해 주세요.", 503);
    }
    private static ApiException upstream() {
        return new ApiException("hyundai_owner_unavailable", "현대 차량 정보를 확인하지 못했어요. 잠시 후 다시 연결해 주세요.", 502);
    }
}
