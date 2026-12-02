package com.drivemate.api;

import com.drivemate.api.providers.HyundaiOwnerClient;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class HyundaiOwnerIntegration {
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final HyundaiOwnerClient client;
    private final HyundaiRegistrationMode mode;
    private final VehicleRegistrationService garage;
    private final ObjectMapper mapper;
    private final SecureRandom random = new SecureRandom();

    public HyundaiOwnerIntegration(JdbcTemplate db, TransactionTemplate tx, HyundaiOwnerClient client,
            HyundaiRegistrationMode mode, VehicleRegistrationService garage, ObjectMapper mapper) {
        this.db = db;
        this.tx = tx;
        this.client = client;
        this.mode = mode;
        this.garage = garage;
        this.mapper = mapper;
    }

    public Map<String,String> start(String uid) {
        mode.requireOwner(uid);
        String state = state();
        String url = client.authorize(state);
        tx.executeWithoutResult(s -> {
            garage.lockOwner(uid);
            db.update("DELETE FROM hyundai_owner_sessions WHERE user_id=? OR expires_at<=?", uid, now());
            db.update("INSERT INTO hyundai_owner_sessions (user_id,state_hash,phase,expires_at) VALUES (?,?,?,?)",
                    uid, hash(state), "oauth", now() + 600);
        });
        return Map.of("authorization_url", url);
    }

    public record BrowserResult(String agreementState, String access, String code) {
        @Override public String toString() { return "Hyundai browser completion"; }
    }

    public BrowserResult callback(String state, String code, String providerUser, boolean denied) {
        client.requireConfigured();
        if (state == null || !state.matches("[A-Za-z0-9_-]{43}")) throw invalidState();
        String stateHash = hash(state);
        if (denied) {
            removePending(stateHash);
            throw HyundaiOwnerClient.consentRequired();
        }
        boolean terms = providerUser != null && code == null && providerUser.matches("[A-Za-z0-9_-]{1,128}");
        if (!terms && (providerUser != null || code == null || !code.matches("[A-Za-z0-9._~+/=-]{1,2048}"))) throw invalidState();
        String from = terms ? "terms" : "oauth";
        if (db.update("UPDATE hyundai_owner_sessions SET phase='exchange' WHERE state_hash=? AND phase=? AND expires_at>?",
                stateHash, from, now()) != 1) throw invalidState();
        try {
            Session flow = pending(stateHash);
            mode.requireOwner(flow.uid);
            if (!terms) {
                var grant = client.exchange(code);
                String next = state();
                int updated = db.update("UPDATE hyundai_owner_sessions SET state_hash=?,phase='terms',access_cipher=?,expires_at=?"
                                + " WHERE state_hash=? AND phase='exchange' AND expires_at>?",
                        hash(next), encrypt(flow.uid, grant.value()), now() + grant.lifetimeSeconds(), stateHash, now());
                if (updated != 1) throw invalidState();
                return new BrowserResult(next, grant.value(), null);
            }
            // Only query vehicles after Hyundai's third-party disclosure agreement step.
            client.cars(decrypt(flow));
            // Only the person present in the callback browser can complete the initiating app session.
            String confirmation = String.format(java.util.Locale.ROOT, "%08d", random.nextInt(100_000_000));
            int updated = db.update("UPDATE hyundai_owner_sessions SET phase='confirm',confirm_hash=?"
                            + " WHERE state_hash=? AND phase='exchange' AND expires_at>?",
                    confirmationHash(flow.uid, stateHash, confirmation), stateHash, now());
            if (updated != 1) throw invalidState();
            return new BrowserResult(null, null, confirmation);
        } catch (RuntimeException failure) {
            db.update("DELETE FROM hyundai_owner_sessions WHERE state_hash=? AND phase='exchange'", stateHash);
            throw failure;
        }
    }

    public void confirm(String uid, String code) {
        mode.requireOwner(uid);
        client.requireConfigured();
        if (code == null || !code.matches("[0-9]{8}")) throw badConfirmation();
        boolean accepted = Boolean.TRUE.equals(tx.execute(s -> {
            garage.lockOwner(uid);
            var rows = db.queryForList("SELECT state_hash FROM hyundai_owner_sessions WHERE user_id=? AND phase='confirm' AND expires_at>? AND attempts<5",
                    String.class, uid, now());
            if (rows.isEmpty()) return false;
            String key = rows.get(0);
            if (db.update("UPDATE hyundai_owner_sessions SET phase='active',confirm_hash=NULL WHERE state_hash=? AND phase='confirm' AND confirm_hash=? AND expires_at>?",
                    key, confirmationHash(uid, key, code), now()) == 1) return true;
            db.update("UPDATE hyundai_owner_sessions SET attempts=attempts+1 WHERE state_hash=? AND phase='confirm'", key);
            db.update("DELETE FROM hyundai_owner_sessions WHERE state_hash=? AND attempts>=5", key);
            return false;
        }));
        if (!accepted) throw badConfirmation();
    }

    public List<Map<String,Object>> vehicles(String uid) {
        Session grant = active(uid);
        var rows = client.cars(decrypt(grant)).stream().map(car -> {
            Map<String,Object> row = new LinkedHashMap<>();
            row.put("id", vehicleId(uid, car));
            row.put("name", car.name());
            row.put("model", car.model());
            row.put("powertrain", car.powertrain());
            return row;
        }).toList();
        sameGrant(grant);
        return rows;
    }

    public Map<String,Object> importVehicle(String uid, String id) {
        Session grant = active(uid);
        if (!id.matches("hyundai-[a-f0-9]{64}")) throw unknownCar();
        String access = decrypt(grant);
        var car = client.cars(access).stream().filter(it -> id.equals(vehicleId(uid, it))).findFirst().orElseThrow(HyundaiOwnerIntegration::unknownCar);
        if (car.powertrain() == null) throw new ApiException("hyundai_powertrain_unsupported", "이 차량의 구동 방식은 자동 등록을 지원하지 않아요. 차량을 직접 등록해 주세요.", 422);
        double km = client.odometer(access, car);
        return tx.execute(s -> {
            garage.lockOwner(uid);
            sameGrant(grant);
            var previous = garage.list(uid).stream().filter(row -> id.equals(row.get("id"))).findFirst();
            ObjectNode body;
            if (previous.isPresent()) {
                body = mapper.valueToTree(previous.get());
                body.put("odometerKm", Math.max(km, body.get("odometerKm").doubleValue()));
            } else {
                body = mapper.createObjectNode().put("id", id).put("name", car.name()).put("model", car.model())
                        .put("powertrain", car.powertrain()).put("manufacturer", "현대").put("modelName", car.model())
                        .put("odometerKm", km).put("createdAt", Instant.now().toString());
            }
            return garage.save(uid, id, body);
        });
    }

    private record Session(String uid, String key, String cipher, long expires) {
        @Override public String toString() { return "Hyundai owner session"; }
    }
    private Session active(String uid) {
        mode.requireOwner(uid);
        client.requireConfigured();
        var rows = db.query("SELECT * FROM hyundai_owner_sessions WHERE user_id=? AND phase='active' AND expires_at>?",
                (r,i) -> new Session(uid, r.getString("state_hash"), r.getString("access_cipher"), r.getLong("expires_at")), uid, now());
        if (rows.isEmpty()) throw HyundaiOwnerClient.consentRequired();
        return rows.get(0);
    }
    private void sameGrant(Session grant) {
        if (!active(grant.uid).key.equals(grant.key)) throw HyundaiOwnerClient.consentRequired();
    }
    private Session pending(String stateHash) {
        var rows = db.query("SELECT * FROM hyundai_owner_sessions WHERE state_hash=? AND phase='exchange' AND expires_at>?",
                (r,i) -> new Session(r.getString("user_id"), stateHash, r.getString("access_cipher"), r.getLong("expires_at")), stateHash, now());
        if (rows.isEmpty()) throw invalidState();
        return rows.get(0);
    }
    private void removePending(String key) {
        db.update("DELETE FROM hyundai_owner_sessions WHERE state_hash=? AND phase IN ('oauth','terms')", key);
    }
    private String state() {
        byte[] value = new byte[32];
        random.nextBytes(value);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value);
    }
    private static long now() { return Instant.now().getEpochSecond(); }
    private static String vehicleId(String uid, HyundaiOwnerClient.Car car) { return "hyundai-" + hash(uid + ":" + car.providerId()); }
    private static String hash(String text) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8))); }
        catch (GeneralSecurityException impossible) { throw new IllegalStateException(impossible); }
    }
    private String confirmationHash(String uid, String stateHash, String code) {
        try {
            var mac = javax.crypto.Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(client.encryptionKey(), "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal((uid + ":" + stateHash + ":" + code).getBytes(StandardCharsets.US_ASCII)));
        } catch (GeneralSecurityException impossible) { throw new IllegalStateException(impossible); }
    }
    private String encrypt(String uid, String token) {
        try {
            byte[] iv = new byte[12];
            random.nextBytes(iv);
            byte[] encrypted = cipher(Cipher.ENCRYPT_MODE, uid, iv).doFinal(token.getBytes(StandardCharsets.UTF_8));
            return Base64.getEncoder().encodeToString(ByteBuffer.allocate(iv.length + encrypted.length).put(iv).put(encrypted).array());
        } catch (GeneralSecurityException invalid) { throw new IllegalStateException("현대 연결을 저장할 수 없어요."); }
    }
    private String decrypt(Session grant) {
        try {
            byte[] all = Base64.getDecoder().decode(grant.cipher);
            if (all.length <= 28) throw HyundaiOwnerClient.consentRequired();
            return new String(cipher(Cipher.DECRYPT_MODE, grant.uid, java.util.Arrays.copyOf(all, 12)).doFinal(all, 12, all.length - 12), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException | IllegalArgumentException invalid) { throw HyundaiOwnerClient.consentRequired(); }
    }
    private Cipher cipher(int operation, String uid, byte[] iv) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(operation, new SecretKeySpec(client.encryptionKey(), "AES"), new GCMParameterSpec(128, iv));
        cipher.updateAAD(uid.getBytes(StandardCharsets.UTF_8));
        return cipher;
    }
    private static ApiException invalidState() { return new ApiException("hyundai_invalid_state", "연결 요청이 만료되었어요. 앱에서 다시 시작해 주세요.", 400); }
    private static ApiException badConfirmation() { return new ApiException("hyundai_invalid_confirmation", "확인 코드를 다시 확인해 주세요. 5회 오류 또는 만료 시 현대 연결을 다시 시작해 주세요.", 422); }
    private static ApiException unknownCar() { return new ApiException("hyundai_vehicle_not_found", "이 계정이 접근에 동의한 차량을 선택해 주세요.", 404); }
}
