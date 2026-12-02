package com.drivemate.api;

import java.util.HashSet;
import java.util.Locale;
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

    void requireSample(String userId) {
        if (!isMockOnly(userId) && !isSample(userId)) throw new ApiException("hyundai_sample_forbidden", "이 계정은 현대 계정 연동으로 차량을 불러올 수 있어요.", 403);
    }
}
