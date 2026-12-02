package com.drivemate.api;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.junit.jupiter.api.Assertions.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import org.junit.jupiter.api.Test;

class AnalysisGroupTest {
    @Test void sharesOnlyOverlappingWorkFromTheSameAccountAndGroup() throws Exception {
        var json = new ObjectMapper();
        var request = json.readTree("{\"a\":1,\"b\":2}");
        var reordered = json.readTree("{\"b\":2,\"a\":1}");
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        try (var price = new AnalysisGroup("price", 1); var search = new AnalysisGroup("search", 1)) {
            var leader = new FutureTask<>(() -> price.run("first", request, () -> {
                entered.countDown();
                try { assertTrue(release.await(10, SECONDS)); }
                catch (InterruptedException e) { throw new AssertionError(e); }
                return request;
            }));
            new Thread(leader).start();
            try {
                assertTrue(entered.await(5, SECONDS));
                assertEquals(429, assertThrows(ApiException.class,
                        () -> price.run("second", request, () -> fail("Account isolation"))).status());
                assertSame(reordered, search.run("first", request, () -> reordered));
                var follower = new FutureTask<JsonNode>(() -> price.run("first", reordered, () -> fail("Duplicate execution")));
                var thread = new Thread(follower);
                thread.start();
                long deadline = System.nanoTime() + SECONDS.toNanos(5);
                while (thread.isAlive() && thread.getState() != Thread.State.WAITING && System.nanoTime() < deadline)
                    Thread.sleep(2);
                assertEquals(Thread.State.WAITING, thread.getState());
                release.countDown();
                assertSame(request, follower.get(5, SECONDS));
                assertSame(request, leader.get(5, SECONDS));
            } finally { release.countDown(); }
            assertThrows(IllegalArgumentException.class,
                    () -> price.run("first", request, () -> { throw new IllegalArgumentException(); }));
            assertSame(reordered, price.run("first", request, () -> reordered));
        }
    }
}
