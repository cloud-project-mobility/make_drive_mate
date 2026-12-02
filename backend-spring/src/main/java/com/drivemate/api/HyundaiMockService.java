package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class HyundaiMockService {
    public static final String SOURCE = "hyundai_mock";
    private static final String NOTICE = "직접 만든 2016 아반떼 Mock 차량입니다. 현대 실차 조회나 현대 공식 Sample 응답이 아니에요.";
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;
    private final ObjectMapper json;
    private final VehicleRegistrationService vehicles;
    private final HyundaiMockPolicy policy;

    public HyundaiMockService(JdbcTemplate jdbc, TransactionTemplate transactions, ObjectMapper json,
            VehicleRegistrationService vehicles, HyundaiMockPolicy policy) {
        this.jdbc = jdbc;
        this.transactions = transactions;
        this.json = json;
        this.vehicles = vehicles;
        this.policy = policy;
    }

    public Map<String, Object> status(Map<String, Object> user) {
        boolean eligible = policy.eligible(user);
        return Map.of("eligible", eligible, "connected", eligible && storedId((String) user.get("id")) != null,
                "source", SOURCE, "is_mock", true, "is_sample", false, "live_supported", false,
                "reason", eligible ? "synthetic_vehicle_available" : "not_eligible",
                "notice", eligible ? NOTICE : "이 계정은 Mock 대상이 아니에요. 내 차 등록에서 현대 계정 연결 또는 수기 등록을 선택할 수 있어요.");
    }

    /** Idempotent onboarding: never reset a stored vehicle, user edits, or accumulated distance. */
    public Map<String, Object> importVehicle(Map<String, Object> user) {
        policy.requireEligible(user);
        String owner = (String) user.get("id");
        return transactions.execute(transaction -> {
            vehicles.lockOwner(owner);
            if (storedId(owner) == null) {
                String id = UUID.randomUUID().toString();
                String now = Instant.now().toString();
                JsonNode registration = json.createObjectNode().put("id", id).put("name", "아반떼 Mock")
                        .put("model", "현대 아반떼 · 2016").put("powertrain", "ICE").put("odometerKm", 100000)
                        .put("createdAt", now).put("catalogId", "avante-ad-2016").put("manufacturer", "현대")
                        .put("modelName", "아반떼").put("modelYear", 2016).put("fuel", "휘발유");
                vehicles.save(owner, id, registration);
                JsonNode sample = json.valueToTree(mockStatus(now));
                jdbc.update("INSERT INTO vehicle_sample_status (user_id,vehicle_id,source,body,saved_at) VALUES (?,?,?,?,?)",
                        owner, id, SOURCE, sample.toString(), now);
            }
            return get(user);
        });
    }

    public Map<String, Object> get(Map<String, Object> user) {
        policy.requireEligible(user);
        String owner = (String) user.get("id");
        String id = storedId(owner);
        if (id == null) throw new ApiException("hyundai_mock_not_found", "저장된 현대 Mock 차량이 없어요.", 404);
        Map<String, Object> vehicle = vehicles.list(owner).stream().filter(value -> id.equals(value.get("id")))
                .findFirst().orElseThrow(() -> new ApiException("hyundai_mock_not_found", "저장된 현대 Mock 차량이 없어요.", 404));
        String body = jdbc.queryForObject("SELECT body FROM vehicle_sample_status WHERE user_id=? AND vehicle_id=? AND source=?",
                String.class, owner, id, SOURCE);
        try {
            return Map.of("vehicle", vehicle, "status", json.readTree(body));
        } catch (IOException exception) {
            throw new IllegalStateException("Stored Hyundai mock is invalid", exception);
        }
    }

    public Map<String, Object> vehicleStatus(Map<String, Object> user) {
        Map<String, Object> saved = get(user);
        @SuppressWarnings("unchecked")
        Map<String, Object> vehicle = (Map<String, Object>) saved.get("vehicle");
        @SuppressWarnings("unchecked")
        Map<String, Object> status = new LinkedHashMap<>(json.convertValue(saved.get("status"), Map.class));
        // Legacy vehicle-status contract uses mock/live; retain the precise origin separately.
        status.put("source", "mock");
        status.put("provider", SOURCE);
        status.put("data_source", SOURCE);
        status.put("mode", "mock");
        status.put("vehicle_id", vehicle.get("id"));
        status.put("odometer_km", vehicle.get("odometerKm"));
        status.put("battery_percent", null);
        status.put("freshness", "synthetic");
        status.put("observed_at", null);
        status.put("received_at", status.get("created_at"));
        return status;
    }

    private String storedId(String owner) {
        List<String> ids = jdbc.queryForList("SELECT vehicle_id FROM vehicle_sample_status WHERE user_id=? AND source=?",
                String.class, owner, SOURCE);
        return ids.isEmpty() ? null : ids.get(0);
    }

    private static Map<String, Object> mockStatus(String createdAt) {
        Map<String, Object> status = new LinkedHashMap<>();
        status.put("source", SOURCE);
        status.put("is_mock", true);
        status.put("is_sample", false);
        status.put("live_verified", false);
        status.put("vehicle_profile_source", "synthetic_avante_ad_2016");
        status.put("initial_odometer_km", 100000);
        status.put("range_km", 420);
        status.put("warnings", Map.of("engine_oil", false, "tire_pressure", false, "brake_oil", false,
                "low_fuel", false, "washer_fluid", false, "smart_key_battery", false));
        status.put("created_at", createdAt);
        status.put("notice", NOTICE);
        return status;
    }
}
