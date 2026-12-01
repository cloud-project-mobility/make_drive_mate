package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;

@SpringBootTest(properties={
    "spring.datasource.url=jdbc:h2:mem:cost;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
    "DRIVEMATE_LLM_GLOBAL_DAILY_MICROUSD=77825", "DRIVEMATE_LLM_INPUT_USD_PER_MTOK=1",
    "DRIVEMATE_LLM_OUTPUT_USD_PER_MTOK=1", "DRIVEMATE_LLM_EMBEDDING_USD_PER_MTOK=1"})
class PaidCostTest {
    @Autowired PaidApiBudget ledger;
    @Autowired JdbcTemplate db;
    @Test void concurrentReservationAndAmbiguousFailureKeepTheCapAcrossUsers() throws Exception {
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var executor = Executors.newSingleThreadExecutor();
        var result = new ObjectMapper().readTree("{\"explanation\":{\"provider_call\":{\"usage\":{\"input_tokens\":1,\"output_tokens\":0}}}}");
        try {
            var first = executor.submit(() -> ledger.run("valuation", "u1", () -> {
                entered.countDown();
                try { if (!release.await(10, TimeUnit.SECONDS)) throw new IllegalStateException(); }
                catch (InterruptedException e) { throw new IllegalStateException(e); }
                return result;
            }));
            assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue();
            assertThat(assertThrows(ApiException.class, () -> ledger.run("valuation","u2", () -> result)).code()).isEqualTo("paid_budget_exceeded");
            release.countDown();
            first.get(5, TimeUnit.SECONDS);
            assertThrows(IllegalStateException.class, () -> ledger.run("valuation", "u2", () -> { throw new IllegalStateException(); }));
            assertThat(db.queryForObject("select sum(amount_microusd) from paid_api_calls", Long.class)).isEqualTo(77825);
            assertThat(db.queryForObject("select count(*) from paid_api_calls where status='uncertain'", Integer.class)).isEqualTo(1);
            assertThrows(ApiException.class, () -> ledger.run("valuation","u3", () -> result));
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }
}
