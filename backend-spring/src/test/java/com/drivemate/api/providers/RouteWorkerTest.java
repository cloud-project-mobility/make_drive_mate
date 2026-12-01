package com.drivemate.api.providers;

import com.drivemate.api.Auth;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.util.HashMap;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class RouteWorkerTest {
    @Test void authenticateBeforeDispatchAndDeferKakaoUntilWorkerRuns() throws Exception {
        var auth = mock(Auth.class);
        var kakao = mock(KakaoProvider.class);
        var controller = new ProviderController(auth, null, kakao, null, null, null);
        var request = mock(HttpServletRequest.class);
        var body = new ObjectMapper().readTree("""
                {"origin":{"longitude":127,"latitude":37},"destination":{"longitude":128,"latitude":38},
                 "arrival_at":"2026-12-03T02:00:00Z","walk_minutes":5,"buffer_minutes":0}
                """);
        var job = controller.route(body, request);
        verify(auth).requireProvider(request);
        verifyNoInteractions(kakao);
        when(kakao.route(anyMap(), anyMap())).thenReturn(new HashMap<>(Map.of("duration_s", 600)));
        var result = job.call();
        assertEquals("2026-12-03T01:45:00Z", result.get("departure_at"));
        verify(kakao).route(anyMap(), anyMap());
    }
}
