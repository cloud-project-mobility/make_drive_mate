package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class OnbidFreshnessController {
    public record Freshness(String source_from, String source_through, String published_at,
                            String data_version, int clean_count, boolean overdue) {}

    private final Auth auth;
    private final ObjectMapper json;
    private final String path;

    public OnbidFreshnessController(Auth auth, ObjectMapper json,
            @Value("${DRIVEMATE_ANALYTICS_FRESHNESS:}") String path) {
        this.auth = auth;
        this.json = json;
        this.path = path;
    }

    @GetMapping("/api/v1/analytics/freshness")
    public Freshness freshness(HttpServletRequest request) {
        auth.require(request);
        try (var input = Files.newInputStream(Path.of(path))) {
            byte[] bytes = input.readNBytes(4097);
            if (bytes.length > 4096) throw new IOException("Oversize");
            var data = json.readTree(bytes);
            var first = LocalDate.parse(data.path("source_from").textValue());
            var last = LocalDate.parse(data.path("source_through").textValue());
            var day = LocalDate.parse(data.path("business_date").textValue());
            var time = OffsetDateTime.parse(data.path("published_at").textValue());
            String version = data.path("data_version").asText("");
            var count = data.path("clean_count");
            if (first.isAfter(last) || !last.plusDays(1).equals(day) || !version.matches("[0-9a-f]{64}")
                    || !count.isIntegralNumber() || !count.canConvertToInt() || count.intValue() < 0) {
                throw new IOException("Invalid metadata");
            }
            var now = java.time.ZonedDateTime.now(ZoneId.of("Asia/Seoul"));
            var due = now.minusHours(6).toLocalDate();
            return new Freshness(first.toString(), last.toString(), time.toString(), version, count.intValue(), day.isBefore(due));
        } catch (Exception error) {
            throw new ApiException("freshness_unavailable", "게시된 일일 공매 자료의 기준일을 확인할 수 없어요.", 503);
        }
    }
}
