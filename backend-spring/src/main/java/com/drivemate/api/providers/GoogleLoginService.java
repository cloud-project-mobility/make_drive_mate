package com.drivemate.api.providers;

import static com.drivemate.api.providers.ProviderSupport.map;
import com.drivemate.api.ApiException;
import com.drivemate.api.GoogleIdentity;
import com.drivemate.api.Store;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** One-time login handoff: browser receives only state; the initiating app owns a separate secret ticket. */
@Service
public class GoogleLoginService {
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transactions;
    private final Store store;
    private final GoogleOAuthClient oauth;
    private final GoogleIdentityVerifier verifier;
    private final GoogleIntegration calendar;
    private final SecureRandom random = new SecureRandom();
    private record Attempt(String ticketHash, String stateHash, String verifier, String nonce, long expiresAt,
                           String status, String targetUserId, String targetSessionHash, String userId,
                           boolean connected, String errorCode, String errorMessage, String platform,
                           String browserBindingHash, String returnCodeHash) { }

    public GoogleLoginService(JdbcTemplate jdbc, PlatformTransactionManager manager, Store store,
            GoogleOAuthClient oauth, GoogleIdentityVerifier verifier, GoogleIntegration calendar) {
        this.jdbc = jdbc; this.transactions = new TransactionTemplate(manager); this.store = store;
        this.oauth = oauth; this.verifier = verifier; this.calendar = calendar;
    }

    public boolean configured() { return calendar.configured(); }

    public Map<String, Object> start(Store.SessionIdentity target, String platform, String browserBinding) {
        if (!configured()) throw new ApiException("oauth_not_configured", "Google 로그인은 서버의 OAuth 설정 후 사용할 수 있어요.", 503);
        if (!java.util.Set.of("web", "native").contains(platform) || "web".equals(platform) && !validSecret(browserBinding)) throw ApiException.invalid();
        String ticket = randomToken(), state = randomToken(), proof = randomToken(), nonce = randomToken();
        String ticketHash = Store.digest(ticket), stateHash = Store.digest(state);
        String challenge;
        try { challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(proof.getBytes(StandardCharsets.US_ASCII))); }
        catch (java.security.GeneralSecurityException error) { throw new IllegalStateException("SHA-256 unavailable"); }
        String url = oauth.authorizationUrl(state, challenge, nonce);
        transactions.executeWithoutResult(status -> {
            jdbc.update("DELETE FROM google_login_attempts WHERE expires_at<=?", System.currentTimeMillis());
            if (target != null && !store.sessionActive(target)) throw expired();
            jdbc.update("INSERT INTO google_login_attempts(ticket_hash,state_hash,verifier,nonce,expires_at,status,target_user_id,target_session_hash,platform,browser_binding_hash) VALUES (?,?,?,?,?,'pending',?,?,?,?)",
                    ticketHash, stateHash, calendar.encrypt(proof, "login-proof:" + stateHash),
                    calendar.encrypt(nonce, "login-nonce:" + stateHash), System.currentTimeMillis() + 600_000,
                    target == null ? null : target.userId(), target == null ? null : target.tokenHash(), platform,
                    browserBinding == null ? null : Store.digest(browserBinding));
        });
        return map("authorization_url", url, "login_ticket", ticket, "expires_in", 600);
    }

    public boolean ownsState(String state) {
        return state != null && state.matches("[A-Za-z0-9_-]{32,256}")
                && !jdbc.queryForList("SELECT ticket_hash FROM google_login_attempts WHERE state_hash=?", Store.digest(state)).isEmpty();
    }

    public String callback(String state, String code, String providerError, String browserBinding) {
        if (state == null || !state.matches("[A-Za-z0-9_-]{32,256}")) throw expired();
        String hash = Store.digest(state);
        Attempt attempt = transactions.execute(status -> {
            List<Attempt> rows = attempts("state_hash", hash, true);
            if (rows.isEmpty() || !"pending".equals(rows.get(0).status()) || rows.get(0).expiresAt() <= System.currentTimeMillis()) throw expired();
            requireBrowser(rows.get(0), browserBinding);
            jdbc.update("UPDATE google_login_attempts SET status='processing' WHERE state_hash=?", hash);
            return rows.get(0);
        });
        try {
            if (providerError != null || code == null || code.isBlank())
                throw new ApiException("oauth_denied", "Google 로그인이 취소됐어요. 다시 시작할 수 있어요.", 400);
            requireTargetSession(attempt);
            GoogleOAuthClient.LoginTokens tokens = oauth.exchangeLogin(code, calendar.decrypt(attempt.verifier(), "login-proof:" + hash));
            GoogleIdentity identity = verifier.verify(tokens.idToken(), calendar.decrypt(attempt.nonce(), "login-nonce:" + hash));
            String returnCode = "native".equals(attempt.platform()) ? randomToken() : null;
            transactions.executeWithoutResult(status -> {
                List<Attempt> current = attempts("state_hash", hash, true);
                if (current.isEmpty() || !"processing".equals(current.get(0).status()) || attempt.expiresAt() <= System.currentTimeMillis()) throw expired();
                requireTargetSession(attempt);
                String uid = store.resolveGoogleIdentity(identity, attempt.targetUserId());
                boolean connected = calendar.saveLoginGrant(uid, identity.subject(), tokens);
                jdbc.update("UPDATE google_login_attempts SET status='complete',user_id=?,calendar_connected=?,verifier='',nonce='',return_code_hash=? WHERE state_hash=?",
                        uid, connected, returnCode == null ? null : Store.digest(returnCode), hash);
            });
            return returnCode;
        } catch (ApiException error) {
            fail(hash, error.code(), error.getMessage()); throw error;
        } catch (ProviderException error) {
            fail(hash, error.code(), error.getMessage()); throw error;
        } catch (DuplicateKeyException error) {
            ApiException safe = new ApiException("google_account_link_required", "계정 정보가 변경됐어요. 기존 DriveMate 계정으로 로그인한 뒤 Google 계정을 연결해 주세요.", 409);
            fail(hash, safe.code(), safe.getMessage()); throw safe;
        } catch (IllegalArgumentException error) {
            ApiException safe = new ApiException("google_identity_invalid", "Google 인증 응답을 확인할 수 없어요. 다시 시작해 주세요.", 401);
            fail(hash, safe.code(), safe.getMessage()); throw safe;
        }
    }

    public Map<String, Object> complete(String ticket, String browserBinding, String returnCode) {
        if (ticket == null || !ticket.matches("[A-Za-z0-9_-]{43}")) throw expired();
        return transactions.execute(status -> {
            List<Attempt> rows = attempts("ticket_hash", Store.digest(ticket), true);
            if (rows.isEmpty()) throw expired();
            Attempt attempt = rows.get(0);
            if (attempt.expiresAt() <= System.currentTimeMillis()) throw expired();
            requireBrowser(attempt, browserBinding);
            requireTargetSession(attempt);
            if ("failed".equals(attempt.status())) throw new ApiException(attempt.errorCode(), attempt.errorMessage(), 409);
            if (!"complete".equals(attempt.status())) return map("status", "pending");
            if ("native".equals(attempt.platform())) {
                if (returnCode == null) return map("status", "pending");
                if (!validSecret(returnCode) || !Store.digest(returnCode).equals(attempt.returnCodeHash()))
                    throw new ApiException("google_return_invalid", "Google 로그인 복귀 정보를 확인할 수 없어요. 로그인한 앱으로 돌아가 주세요.", 409);
            }
            jdbc.update("DELETE FROM google_login_attempts WHERE ticket_hash=?", attempt.ticketHash());
            Map<String, Object> session = store.newGoogleSession(attempt.userId());
            @SuppressWarnings("unchecked") Map<String, Object> user = (Map<String, Object>) session.get("user");
            return map("status", "complete", "session", session, "google_calendar", map("connected", attempt.connected()),
                    "profile", map("name", user.get("name"), "given_name", user.get("given_name"), "family_name", user.get("family_name"), "picture", user.get("picture")));
        });
    }

    private List<Attempt> attempts(String column, String hash, boolean locked) {
        // Both column values are constants chosen internally, never user input.
        return jdbc.query("SELECT * FROM google_login_attempts WHERE " + column + "=?" + (locked ? " FOR UPDATE" : ""),
                (row, index) -> new Attempt(row.getString("ticket_hash"), row.getString("state_hash"), row.getString("verifier"), row.getString("nonce"),
                        row.getLong("expires_at"), row.getString("status"), row.getString("target_user_id"), row.getString("target_session_hash"),
                        row.getString("user_id"), row.getBoolean("calendar_connected"), row.getString("error_code"), row.getString("error_message"),
                        row.getString("platform"), row.getString("browser_binding_hash"), row.getString("return_code_hash")), hash);
    }

    private static boolean validSecret(String value) { return value != null && value.matches("[A-Za-z0-9_-]{43}"); }
    private static void requireBrowser(Attempt attempt, String binding) {
        if ("web".equals(attempt.platform()) && (!validSecret(binding) || !Store.digest(binding).equals(attempt.browserBindingHash())))
            throw new ApiException("google_browser_mismatch", "Google 로그인을 시작한 브라우저에서 다시 시도해 주세요.", 409);
    }

    private void requireTargetSession(Attempt attempt) {
        if (attempt.targetUserId() != null && !store.sessionActive(new Store.SessionIdentity(attempt.targetUserId(), attempt.targetSessionHash(), attempt.expiresAt())))
            throw new ApiException("google_link_session_expired", "계정 연결을 시작한 로그인이 만료됐어요. 다시 로그인한 뒤 연결해 주세요.", 409);
    }
    private void fail(String hash, String code, String message) {
        jdbc.update("UPDATE google_login_attempts SET status='failed',error_code=?,error_message=?,verifier='',nonce='' WHERE state_hash=? AND status='processing'", code, message, hash);
    }
    private String randomToken() { byte[] bytes = new byte[32]; random.nextBytes(bytes); return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes); }
    private static ApiException expired() { return new ApiException("google_login_expired", "Google 로그인 요청이 만료되었거나 이미 완료됐어요. 다시 시작해 주세요.", 409); }
}
