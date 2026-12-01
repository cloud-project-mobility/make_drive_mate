package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;

class ResidentPriceWorkerTest {
    private final ObjectMapper json = new ObjectMapper();
    private static final String ECHO = """
            import sys,json
            for frame in sys.stdin:
                key, body = frame.rstrip().split('\\t', 1)
                print(json.dumps({'id':key,'exit':0,'body':json.loads(body)}),flush=True)
            """;

    @Test void timeoutAndMismatchedFrameCannotReachNextRequest() {
        try (var worker = new ResidentPriceWorker(json)) {
            var req = json.createObjectNode().put("account", "synthetic");
            for (String script : List.of("import time; time.sleep(5)", ECHO.replace("'id':key", "'id':'stale'"))) {
                var error = assertThrows(ApiException.class, () -> worker.run(
                        List.of("python3", "-c", script), req, 1, cmd -> new ProcessBuilder(cmd).start()));
                assertThat(error.status()).isIn(504, 502);
            }
            var starts = new AtomicInteger();
            for (int i=0; i<2; i++) {
                var next = json.createObjectNode().put("input", i);
                assertThat(worker.run(List.of("python3", "-c", ECHO), next, 5, cmd -> {
                    starts.incrementAndGet();
                    return new ProcessBuilder(cmd).start();
                }).body()).isEqualTo(next);
            }
            assertThat(starts.get()).isEqualTo(1);
        }
    }
}
