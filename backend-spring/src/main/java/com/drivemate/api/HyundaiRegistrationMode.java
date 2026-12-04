package com.drivemate.api;

import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class HyundaiRegistrationMode {
    private final Set<String> sampleAccounts;
    private final org.springframework.jdbc.core.JdbcTemplate db;
    private final HyundaiMockPolicy mock;

    public HyundaiRegistrationMode(String configuredIds) { this(configuredIds, null, new HyundaiMockPolicy("")); }

    @org.springframework.beans.factory.annotation.Autowired
    public HyundaiRegistrationMode(@Value("${DRIVEMATE_HYUNDAI_SAMPLE_ACCOUNT_IDS:}") String configuredIds,
            org.springframework.jdbc.core.JdbcTemplate db, HyundaiMockPolicy mock) {
        this.db = db;
        this.mock = mock;
        Set<String> parsed = new HashSet<>();
        if (!configuredIds.isBlank()) {
            for (String value : configuredIds.split(",", -1)) {
                String id = value.trim().toLowerCase(Locale.ROOT);
                if (!id.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")) {
                    throw new IllegalArgumentException("DRIVEMATE_HYUNDAI_SAMPLE_ACCOUNT_IDS must contain comma-separated account UUIDs.");
                }
                parsed.add(id);
            }
        }
        this.sampleAccounts = Set.copyOf(parsed);
    }

    public boolean isSample(String userId) { return sampleAccounts.contains(userId); }

    public boolean isMockOnly(String userId) {
        return db != null && db.queryForList("SELECT email FROM google_identities WHERE user_id=?", String.class, userId)
                .stream().anyMatch(mock::reservedEmail);
    }

    public void requireOwner(String userId) {
        if (isMockOnly(userId)) throw new ApiException("hyundai_owner_forbidden", "이 계정은 현대 개발자 Sample API를 사용해요.", 403);
        if (isSample(userId)) throw new ApiException("hyundai_owner_forbidden", "이 테스트 계정은 현대 샘플 차량을 사용해요.", 403);
    }

    private boolean canUseSample(Map<String, Object> user, String mode) {
        if (mock.eligible(user)) return true;
        String id = (String) user.get("id");
        return "mock".equals(mode) && isSample(id) && !mock.reservedEmail((String) user.get("email")) && !isMockOnly(id);
    }

    String forSession(Map<String, Object> user, String mode) {
        if (canUseSample(user, mode)) return "sample";
        String id = (String) user.get("id");
        if (isMockOnly(id)) throw new ApiException("hyundai_google_sign_in_required",
                "현대 개발자 샘플을 보려면 연결한 Google 계정으로 로그인해 주세요. 직접 입력도 가능해요.", 403);
        if (isSample(id)) throw new ApiException("hyundai_sample_not_allowed",
                "현재 서버에서는 이 개발용 차량 샘플을 사용할 수 없어요. 직접 입력으로 등록해 주세요.", 403);
        return "owner";
    }

    void requireSample(Map<String, Object> user, String mode) {
        if (canUseSample(user, mode)) return;
        mock.requireOfficialSampleAccess(user, mode);
        throw new ApiException("hyundai_sample_forbidden", "이 계정은 현대 계정 연동으로 차량을 불러올 수 있어요.", 403);
    }
}
