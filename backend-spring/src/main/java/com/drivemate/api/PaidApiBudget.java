package com.drivemate.api;

import com.fasterxml.jackson.databind.JsonNode;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Locale;
import java.util.UUID;
import java.util.function.Supplier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

/** UTC accounting. An ambiguous provider failure keeps its reservation, including across restarts. */
@Component
public class PaidApiBudget {
    private final JdbcTemplate db;
    private final TransactionTemplate transaction;
    private final Environment config;
    private final int dailyLimit;
    private final int slots;

    public PaidApiBudget(JdbcTemplate db, TransactionTemplate transaction, Environment config,
            @Value("${DRIVEMATE_LLM_DAILY_LIMIT:20}") int dailyLimit,
            @Value("${DRIVEMATE_LLM_CONCURRENCY:2}") int slots) {
        if (dailyLimit < 0 || dailyLimit > 1000 || slots < 1 || slots > 2)
            throw new IllegalArgumentException("Invalid paid call capacity");
        this.db = db;
        this.transaction = transaction;
        this.config = config;
        this.dailyLimit = dailyLimit;
        this.slots = slots;
    }

    private long limit(String scope) {
        return config.getProperty("DRIVEMATE_LLM_" + scope + "_DAILY_MICROUSD", Long.class, -1L);
    }

    public JsonNode run(String feature, String user, Supplier<JsonNode> call) {
        long global = limit("GLOBAL"), account = limit("USER"), featureLimit = limit(feature.toUpperCase(Locale.ROOT));
        boolean priced = global >= 0 || account >= 0 || featureLimit >= 0;
        Rates rates = priced ? new Rates(config) : null;
        // Maximum priced payload, including message framing. The worker enforces the byte limit.
        long reserve = priced ? rates.cost(65536, 4096, 8192) : 0;
        String id = UUID.randomUUID().toString();
        String day = LocalDate.now(ZoneOffset.UTC).toString();
        String subject = Store.digest(day + "/" + user);
        transaction.executeWithoutResult(tx -> {
            db.queryForObject("SELECT id FROM paid_budget_lock WHERE id=1 FOR UPDATE", Integer.class);
            long now = Instant.now().toEpochMilli();
            var totals = db.queryForMap("""
                SELECT COUNT(*) AS calls, COALESCE(SUM(amount_microusd),0) AS total,
                  COALESCE(SUM(CASE WHEN subject_hash=? THEN amount_microusd ELSE 0 END),0) AS per_user,
                  COALESCE(SUM(CASE WHEN feature=? THEN amount_microusd ELSE 0 END),0) AS per_feature
                FROM paid_api_calls WHERE utc_day=?
                """, subject, feature, day);
            long active = db.queryForObject("SELECT COUNT(*) FROM paid_api_calls WHERE lease_until>?", Long.class, now);
            if (active >= slots || ((Number) totals.get("calls")).longValue() >= dailyLimit)
                throw new ApiException("rate_limited", "유료 분석 호출 한도에 도달했어요.", 429, "paid_api");
            if (exceeds(totals.get("total"), reserve, global) || exceeds(totals.get("per_user"), reserve, account)
                    || exceeds(totals.get("per_feature"), reserve, featureLimit))
                throw new ApiException("paid_budget_exceeded", "유료 설명 예산을 모두 사용했어요.", 429);
            db.update("INSERT INTO paid_api_calls VALUES (?,?,?,?,?,?,?)",
                    id, day, subject, feature, reserve, now + 180_000L, priced ? "reserved" : "unpriced");
        });
        try {
            JsonNode response = call.get();
            Long actual = priced ? rates.actual(feature, response) : null;
            db.update("UPDATE paid_api_calls SET amount_microusd=?, lease_until=0, status=? WHERE id=?",
                    actual == null ? reserve : actual, !priced ? "unpriced" : actual == null ? "uncertain" : "settled", id);
            return response;
        } catch (RuntimeException failure) {
            db.update("UPDATE paid_api_calls SET lease_until=0, status=? WHERE id=?", priced ? "uncertain" : "unpriced", id);
            throw failure;
        }
    }

    private static boolean exceeds(Object current, long reserve, long limit) {
        return limit >= 0 && reserve > limit - ((Number) current).longValue();
    }

    // USD per million tokens is numerically equal to micro-USD per token.
    private record Rates(BigDecimal input, BigDecimal output, BigDecimal embedding) {
        Rates(Environment env) {
            this(rate(env, "INPUT"), rate(env, "OUTPUT"), rate(env, "EMBEDDING"));
        }
        private static BigDecimal rate(Environment env, String type) {
            var rate = env.getProperty("DRIVEMATE_LLM_" + type + "_USD_PER_MTOK", BigDecimal.class);
            if (rate == null || rate.signum() <= 0 || rate.compareTo(BigDecimal.valueOf(10000)) > 0)
                throw new ApiException("paid_budget_unconfigured", "유료 설명 단가 설정을 확인해 주세요.", 503);
            return rate;
        }
        long cost(long inputs, long outputs, long embeddings) {
            return input.multiply(BigDecimal.valueOf(inputs)).add(output.multiply(BigDecimal.valueOf(outputs)))
                    .add(embedding.multiply(BigDecimal.valueOf(embeddings))).setScale(0, RoundingMode.CEILING).longValueExact();
        }
        Long actual(String feature, JsonNode response) {
            long embeddings = 0;
            JsonNode usage;
            if (feature.equals("knowledge")) {
                var provider = response.at("/result/provider_call");
                embeddings = tokens(provider.path("embedding_input_tokens"));
                if (embeddings < 0) return null;
                if ("not_called".equals(provider.path("llm_status").asText())) return cost(0, 0, embeddings);
                usage = provider.at("/selection/usage");
            } else if (feature.equals("assistant")) {
                var provider = response.path("provider");
                embeddings = tokens(provider.path("embedding_input_tokens"));
                if (embeddings < 0) return null;
                if ("not_called".equals(provider.path("status").asText())) return cost(0, 0, embeddings);
                usage = provider.path("usage");
            } else {
                if ("llm_not_configured".equals(response.at("/explanation/fallback_reason").asText())) return 0L;
                usage = response.at("/explanation/provider_call/usage");
            }
            long inputs = tokens(usage.path("input_tokens")), outputs = tokens(usage.path("output_tokens"));
            return inputs < 0 || outputs < 0 ? null : cost(inputs, outputs, embeddings);
        }
        private static long tokens(JsonNode n) {
            return n.isIntegralNumber() && n.canConvertToInt() && n.intValue() >= 0 ? n.intValue() : -1;
        }
    }
}
