package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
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
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class Store {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int PASSWORD_ITERATIONS = 600_000;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;
    private final ObjectMapper json;
    private final AppSettings settings;
    private final AtomicLong lastRateCleanup = new AtomicLong();

    public Store(JdbcTemplate jdbc, TransactionTemplate transactions, ObjectMapper json, AppSettings settings) {
        this.jdbc = jdbc;
        this.transactions = transactions;
        this.json = json;
        this.settings = settings;
    }

    public void health() { jdbc.queryForList("SELECT id FROM accounts WHERE 1=0"); }

    public static String digest(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private static String random(int bytes) {
        byte[] data = new byte[bytes];
        RANDOM.nextBytes(data);
        return HexFormat.of().formatHex(data);
    }

    private static String passwordHash(String password, String salt) {
        PBEKeySpec spec = new PBEKeySpec(password.toCharArray(), HexFormat.of().parseHex(salt), PASSWORD_ITERATIONS, 256);
        try {
            return HexFormat.of().formatHex(SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded());
        } catch (GeneralSecurityException exception) {
            throw new IllegalStateException("Password hashing is unavailable", exception);
        } finally {
            spec.clearPassword();
        }
    }

    public Map<String, Object> register(String email, String password) {
        String userId = UUID.randomUUID().toString();
        String salt = random(16);
        String hash = passwordHash(password, salt);
        try {
            return transactions.execute(status -> {
                jdbc.update("INSERT INTO accounts (id,email,salt,password_hash,created_at) VALUES (?,?,?,?,?)",
                        userId, email, salt, hash, Instant.now().toString());
                return newSession(Map.of("id", userId, "email", email));
            });
        } catch (DuplicateKeyException exception) {
            throw new ApiException("email_exists", "이미 등록된 이메일이에요.", 409);
        }
    }

    public Map<String, Object> login(String email, String password) {
        var rows = jdbc.queryForList("SELECT id,salt,password_hash FROM accounts WHERE email=?", email);
        var row = rows.isEmpty() ? null : rows.get(0);
        String salt = row == null ? "00".repeat(16) : (String) row.get("salt");
        String expected = row == null ? "00".repeat(32) : (String) row.get("password_hash");
        if (!passwordMatches(password, salt, expected) || row == null) throw invalidCredentials();
        // Recheck the verified password version while creating the session. Hashing holds no DB lock.
        return transactions.execute(status -> {
            var current = jdbc.queryForList("SELECT id FROM accounts WHERE id=? AND password_hash=? FOR UPDATE",
                    String.class, row.get("id"), expected);
            if (current.isEmpty()) throw invalidCredentials();
            return newSession(Map.of("id", row.get("id"), "email", email));
        });
    }

    private static ApiException invalidCredentials() {
        return new ApiException("invalid_credentials", "이메일 또는 비밀번호를 확인해 주세요.", 401);
    }

    private static boolean passwordMatches(String password, String salt, String expected) {
        String actual = passwordHash(password, salt);
        return MessageDigest.isEqual(actual.getBytes(StandardCharsets.US_ASCII), expected.getBytes(StandardCharsets.US_ASCII));
    }

    public void changePassword(String userId, String currentPassword, String newPassword) {
        var rows = jdbc.queryForList("SELECT salt,password_hash FROM accounts WHERE id=?", userId);
        if (rows.isEmpty()) throw new ApiException("unauthorized", "다시 로그인해 주세요.", 401);
        var row = rows.get(0);
        String previous = (String) row.get("password_hash");
        if (!passwordMatches(currentPassword, (String) row.get("salt"), previous)) {
            throw new ApiException("invalid_current_password", "현재 비밀번호를 확인해 주세요.", 400);
        }
        String salt = random(16);
        String next = passwordHash(newPassword, salt);
        transactions.executeWithoutResult(status -> {
            int updated = jdbc.update("UPDATE accounts SET salt=?,password_hash=? WHERE id=? AND password_hash=?",
                    salt, next, userId, previous);
            if (updated != 1) throw new ApiException("invalid_current_password", "현재 비밀번호를 확인해 주세요.", 400);
            jdbc.update("DELETE FROM sessions WHERE user_id=?", userId);
        });
    }

    private Map<String, Object> newSession(Map<String, Object> user) {
        user = new LinkedHashMap<>(user);
        user.putIfAbsent("auth_provider", "password");
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        Instant expires = Instant.now().plusSeconds(settings.sessionHours() * 3600L);
        jdbc.update("DELETE FROM sessions WHERE expires_at <= ?", System.currentTimeMillis());
        jdbc.update("INSERT INTO sessions (token_hash,user_id,expires_at,auth_provider) VALUES (?,?,?,?)",
                digest(token), user.get("id"), expires.toEpochMilli(), user.get("auth_provider"));
        return Map.of("access_token", token, "token_type", "bearer", "user", user, "expires_at", expires.toString());
    }

    public Map<String, Object> authenticate(String token) {
        List<Map<String, Object>> users = jdbc.queryForList(
                "SELECT a.id,CASE WHEN s.auth_provider='google' THEN g.email ELSE a.email END AS email," +
                "s.auth_provider,g.subject AS google_sub,g.name,g.given_name,g.family_name,g.picture " +
                "FROM sessions s JOIN accounts a ON a.id=s.user_id LEFT JOIN google_identities g " +
                "ON s.auth_provider='google' AND g.user_id=s.user_id WHERE s.token_hash=? AND s.expires_at>?",
                digest(token), System.currentTimeMillis());
        if (users.isEmpty()) {
            throw new ApiException("unauthorized", "로그인이 필요하거나 세션이 만료됐어요.", 401);
        }
        Map<String, Object> user = users.get(0);
        if ("google".equals(user.get("auth_provider"))) {
            if (user.get("google_sub") == null) throw new ApiException("unauthorized", "Google 계정 연결을 확인할 수 없어요.", 401);
            return user;
        }
        return Map.of("id", user.get("id"), "email", user.get("email"), "auth_provider", user.get("auth_provider"));
    }

    /** Called only with a server-verified Google identity. Email alone never links an existing account. */
    public String resolveGoogleIdentity(GoogleIdentity identity, String linkUserId) {
        return transactions.execute(status -> {
            List<String> owners = jdbc.query("SELECT user_id FROM google_identities WHERE subject=? FOR UPDATE",
                    (row, index) -> row.getString(1), identity.subject());
            String userId;
            if (!owners.isEmpty()) {
                userId = owners.get(0);
                if (linkUserId != null && !linkUserId.equals(userId)) throw googleLinkConflict();
            } else if (linkUserId != null) {
                List<String> emails = jdbc.query("SELECT email FROM accounts WHERE id=? FOR UPDATE",
                        (row, index) -> row.getString(1), linkUserId);
                if (emails.isEmpty() || !emails.get(0).equalsIgnoreCase(identity.email())) throw googleLinkConflict();
                if (!jdbc.queryForList("SELECT subject FROM google_identities WHERE user_id=?", linkUserId).isEmpty()) throw googleLinkConflict();
                userId = linkUserId;
            } else {
                if (!jdbc.queryForList("SELECT id FROM accounts WHERE email=?", identity.email()).isEmpty()) {
                    throw new ApiException("google_account_link_required", "같은 이메일의 DriveMate 계정이 있어요. 기존 계정으로 로그인한 뒤 Google 계정을 연결해 주세요.", 409);
                }
                userId = UUID.randomUUID().toString();
                // Google-only accounts have no usable password. Never derive a password from public profile data.
                jdbc.update("INSERT INTO accounts(id,email,salt,password_hash,created_at) VALUES (?,?,?,?,?)",
                        userId, identity.email(), random(16), random(32), Instant.now().toString());
            }
            if (owners.isEmpty()) {
                jdbc.update("INSERT INTO google_identities(subject,user_id,email,name,given_name,family_name,picture) VALUES (?,?,?,?,?,?,?)",
                        identity.subject(), userId, identity.email(), identity.name(), identity.givenName(), identity.familyName(), identity.picture());
            } else {
                jdbc.update("UPDATE google_identities SET email=?,name=?,given_name=?,family_name=?,picture=? WHERE subject=?",
                        identity.email(), identity.name(), identity.givenName(), identity.familyName(), identity.picture(), identity.subject());
            }
            return userId;
        });
    }

    private static ApiException googleLinkConflict() {
        return new ApiException("google_account_link_conflict", "현재 DriveMate 계정과 같은 이메일의 Google 계정을 선택해 주세요. 이미 다른 계정에 연결된 Google 계정은 사용할 수 없어요.", 409);
    }

    private Map<String, Object> googleUser(String userId) {
        List<Map<String, Object>> users = jdbc.queryForList("SELECT user_id AS id,email,subject AS google_sub,name,given_name,family_name,picture FROM google_identities WHERE user_id=?", userId);
        if (users.isEmpty()) throw new ApiException("unauthorized", "Google 계정 연결을 확인할 수 없어요. 다시 로그인해 주세요.", 401);
        Map<String, Object> user = new LinkedHashMap<>(users.get(0));
        user.put("auth_provider", "google");
        return user;
    }

    public Map<String, Object> newGoogleSession(String userId) { return newSession(googleUser(userId)); }

    /** Persist only an already verified Google session. Neither resume nor repeated remember
     * can move the original 30-day authentication deadline. The idle limit is seven days. */
    public Map<String, Object> persistentGoogleSession(String token, boolean remember) {
        return transactions.execute(status -> {
            long now = System.currentTimeMillis();
            var rows = jdbc.queryForList("SELECT user_id,expires_at,auth_provider,persistent_expires_at " +
                    "FROM sessions WHERE token_hash=? FOR UPDATE", digest(token));
            if (rows.isEmpty()) throw new ApiException("unauthorized", "다시 로그인해 주세요.", 401);
            var row = rows.get(0);
            Long deadline = row.get("persistent_expires_at") instanceof Number n ? n.longValue() : null;
            if (!"google".equals(row.get("auth_provider")) || ((Number) row.get("expires_at")).longValue() <= now
                    || (!remember && deadline == null) || (deadline != null && deadline <= now))
                throw new ApiException("unauthorized", "Google 로그인을 다시 확인해 주세요.", 401);
            var user = googleUser((String) row.get("user_id"));
            if (deadline == null) deadline = now + 30L * 24 * 3600 * 1000;
            long expires = Math.min(deadline, now + 7L * 24 * 3600 * 1000);
            jdbc.update("UPDATE sessions SET expires_at=?,persistent_expires_at=? WHERE token_hash=?",
                    expires, deadline, digest(token));
            return Map.of("access_token", token, "token_type", "bearer", "user", user,
                    "expires_at", Instant.ofEpochMilli(expires).toString());
        });
    }

    public void logout(String token) { jdbc.update("DELETE FROM sessions WHERE token_hash=?", digest(token)); }

    public record SessionIdentity(String userId, String tokenHash, long expiresAt) { }

    public SessionIdentity authenticateSession(String token) {
        String hash = digest(token);
        List<SessionIdentity> rows = jdbc.query(
                "SELECT user_id,expires_at FROM sessions WHERE token_hash=? AND expires_at>?",
                (row, index) -> new SessionIdentity(row.getString("user_id"), hash, row.getLong("expires_at")),
                hash, System.currentTimeMillis());
        if (rows.isEmpty()) throw new ApiException("unauthorized", "로그인이 필요하거나 세션이 만료됐어요.", 401);
        return rows.get(0);
    }

    public boolean sessionActive(SessionIdentity session) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM sessions WHERE token_hash=? AND user_id=? AND expires_at>?",
                Integer.class, session.tokenHash(), session.userId(), System.currentTimeMillis());
        return count != null && count == 1;
    }

    public void deleteAccount(String userId) { jdbc.update("DELETE FROM accounts WHERE id=?", userId); }

    public Map<String, Object> state(String userId) {
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT * FROM snapshots WHERE user_id=?", userId);
        if (rows.isEmpty()) {
            Map<String, Object> empty = new LinkedHashMap<>();
            empty.put("revision", 0);
            empty.put("state", null);
            empty.put("updated_at", null);
            return empty;
        }
        return snapshot(rows.get(0));
    }

    private Map<String, Object> snapshot(Map<String, Object> row) {
        try {
            return Map.of("revision", row.get("revision"), "state", json.readTree((String) row.get("body")),
                    "updated_at", row.get("updated_at"));
        } catch (Exception exception) {
            throw new IllegalStateException("Stored snapshot is invalid", exception);
        }
    }

    public Map<String, Object> saveState(String userId, long expected, JsonNode state) {
        String body = state.toString();
        if (body.getBytes(StandardCharsets.UTF_8).length > 5 * 1024 * 1024) {
            throw new ApiException("snapshot_too_large", "백업은 5 MB 이하여야 해요.", 413);
        }
        return transactions.execute(status -> {
            // Lock the account row so initial uploads and later revisions serialize across API instances.
            List<String> owners = jdbc.queryForList("SELECT id FROM accounts WHERE id=? FOR UPDATE", String.class, userId);
            if (owners.isEmpty()) throw new ApiException("unauthorized", "로그인이 필요해요.", 401);
            Map<String, Object> current = state(userId);
            if (state.equals(current.get("state"))) return current;
            long revision = ((Number) current.get("revision")).longValue();
            if (revision != expected) {
                throw new ApiException("revision_conflict", "서버에 더 새로운 백업이 있어요. 먼저 확인해 주세요.", 409);
            }
            String updated = Instant.now().toString();
            if (revision == 0) {
                jdbc.update("INSERT INTO snapshots (user_id,revision,body,updated_at) VALUES (?,?,?,?)", userId, 1, body, updated);
            } else {
                jdbc.update("UPDATE snapshots SET revision=?,body=?,updated_at=? WHERE user_id=?", revision + 1, body, updated, userId);
            }
            return Map.of("revision", revision + 1, "state", state, "updated_at", updated);
        });
    }

    public void rateLimit(String bucket, int limit, int windowSeconds) {
        long now = System.currentTimeMillis();
        long lastCleanup = lastRateCleanup.get();
        if (now - lastCleanup > 3_600_000 && lastRateCleanup.compareAndSet(lastCleanup, now)) {
            jdbc.update("DELETE FROM rate_limits WHERE reset_at<?", now - 3_600_000);
        }
        if (takeRateSlot(bucket, limit, now, windowSeconds)) return;
        int inserted = jdbc.update("INSERT INTO rate_limits (bucket,attempts,reset_at) VALUES (?,1,?) ON CONFLICT DO NOTHING",
                bucket, now + windowSeconds * 1000L);
        if (inserted == 1 || takeRateSlot(bucket, limit, System.currentTimeMillis(), windowSeconds)) return;
        throw new ApiException("rate_limited", "요청이 많아요. 잠시 후 다시 시도해 주세요.", 429);
    }

    private boolean takeRateSlot(String bucket, int limit, long now, int seconds) {
        return jdbc.update("UPDATE rate_limits SET attempts=CASE WHEN reset_at<=? THEN 1 ELSE attempts+1 END," +
                "reset_at=CASE WHEN reset_at<=? THEN ? ELSE reset_at END WHERE bucket=? AND (reset_at<=? OR attempts<?)",
                now, now, now + seconds * 1000L, bucket, now, limit) == 1;
    }
}
