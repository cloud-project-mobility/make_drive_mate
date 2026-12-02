package com.drivemate.api;

import java.util.Arrays;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** Server-only allowlist; a password session with the same email does not prove Google identity. */
@Component
public class HyundaiMockPolicy {
    private final Set<String> emails;

    public HyundaiMockPolicy(@Value("${DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS:}") String configuredEmails) {
        emails = Arrays.stream(configuredEmails.split(",")).map(String::strip)
                .filter(value -> !value.isEmpty()).map(value -> value.toLowerCase(Locale.ROOT)).collect(Collectors.toUnmodifiableSet());
        if (emails.size() > 100 || emails.stream().anyMatch(value -> value.length() > 254
                || !value.matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]+"))) {
            throw new IllegalArgumentException("DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS must contain email addresses");
        }
    }

    /** Used to deny real Hyundai access for an already verified linked account, including password sessions. */
    public boolean reservedEmail(String email) {
        return email != null && emails.contains(email.toLowerCase(Locale.ROOT));
    }

    public boolean eligible(Map<String, Object> user) {
        return user != null && "google".equals(user.get("auth_provider"))
                && user.get("google_sub") instanceof String subject && !subject.isBlank()
                && user.get("email") instanceof String email && reservedEmail(email);
    }

    public void requireEligible(Map<String, Object> user) {
        if (!eligible(user)) throw new ApiException("hyundai_mock_not_allowed", "이 계정은 현대 Mock 차량을 사용할 수 없어요.", 403);
    }

    public void requireOfficialSampleAccess(Map<String, Object> user, String providerMode) {
        // Remote official samples require a verified allowlisted Google session in production.
        // Preserve explicit development sample accounts in mock provider mode.
        if (!eligible(user) && (!"mock".equals(providerMode) || reservedEmail((String) user.get("email")))) {
            throw new ApiException("hyundai_sample_not_allowed", "현재 계정에서는 현대 공식 Sample 차량을 사용할 수 없어요.", 403);
        }
    }
}
