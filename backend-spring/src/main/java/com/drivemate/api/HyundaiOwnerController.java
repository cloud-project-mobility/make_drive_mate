package com.drivemate.api;

import com.drivemate.api.providers.ProviderException;
import com.drivemate.api.providers.HyundaiOwnerClient;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/integrations/hyundai")
public class HyundaiOwnerController {
    private final Auth auth;
    private final HyundaiOwnerIntegration owners;
    public HyundaiOwnerController(Auth auth, HyundaiOwnerIntegration owners) {
        this.auth = auth;
        this.owners = owners;
    }

    @PostMapping("/authorize")
    public Map<String,String> start(HttpServletRequest request) { return owners.start(user(request)); }

    @PostMapping("/confirm")
    public Map<String,Boolean> confirm(@RequestBody JsonNode body, HttpServletRequest request) {
        String uid = user(request);
        if (body == null || !body.isObject() || body.size() != 1 || !body.path("code").isTextual()) throw ApiException.invalid();
        owners.confirm(uid, body.get("code").textValue());
        return Map.of("confirmed", true);
    }

    @GetMapping("/vehicles")
    public Map<String,List<Map<String,Object>>> vehicles(HttpServletRequest request) {
        return Map.of("vehicles", owners.vehicles(user(request)));
    }
    @PostMapping("/vehicles/{id}/import")
    public Map<String,Object> importVehicle(@PathVariable String id, HttpServletRequest request) {
        return Map.of("vehicle", owners.importVehicle(user(request), id));
    }
    private String user(HttpServletRequest request) { return (String) auth.requireProvider(request).get("id"); }

    @GetMapping("/callback")
    public ResponseEntity<String> callback(HttpServletRequest request) {
        try {
            String destination = request.getHeader("Sec-Fetch-Dest");
            if (destination != null && !"document".equals(destination)) throw ApiException.invalid();
            for (String field : List.of("state", "?state", "code", "userId", "errCode", "error")) {
                if (request.getParameterValues(field) != null && request.getParameterValues(field).length != 1) throw ApiException.invalid();
            }
            String state = request.getParameter("state");
            if (request.getParameter("?state") != null) {
                if (state != null || request.getParameter("userId") == null) throw ApiException.invalid();
                state = request.getParameter("?state");
            }
            if ("4046".equals(request.getParameter("errCode"))) {
                return response(404).body("현대 계정에 등록된 커넥티드 서비스 차량이 없어요. 차량을 확인하거나 DriveMate에서 직접 등록하세요.");
            }
            var result = owners.callback(state, request.getParameter("code"), request.getParameter("userId"),
                    request.getParameter("error") != null || request.getParameter("errCode") != null);
            if (result.agreementState() != null) return agreementForm(result);
            return response(200).body("DriveMate 현대 차량 연결\n\n확인 코드  " + result.code()
                    + "\n\n직접 연결을 시작한 DriveMate 앱의 ‘내 차량 등록’ 화면에 이 8자리 코드를 입력하세요. 다른 사람에게 전달하지 마세요.");
        } catch (ApiException failure) {
            return response(failure.status()).body(failure.getMessage());
        } catch (ProviderException failure) {
            return response(failure.status()).body(failure.getMessage());
        }
    }
    // Hyundai's documented form POST creates the agreement session on Hyundai's own origin.
    // The browser visits their terms page and carries the corresponding provider cookies.
    private static ResponseEntity<String> agreementForm(HyundaiOwnerIntegration.BrowserResult result) {
        String access = org.springframework.web.util.HtmlUtils.htmlEscape(result.access());
        String state = org.springframework.web.util.HtmlUtils.htmlEscape(result.agreementState());
        String html = "<!doctype html><html lang=ko><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
                + "<title>현대 차량 정보 제공 동의</title><h1>현대 차량 정보 제공 동의</h1><p>현대자동차에서 약관을 확인한 뒤 DriveMate로 돌아오세요.</p>"
                + "<form method=post autocomplete=off action='" + HyundaiOwnerClient.AGREEMENT + "'>"
                + "<input type=hidden name=token value='Bearer " + access + "'><input type=hidden name=state value='" + state + "'>"
                + "<button type=submit>현대에서 동의 계속하기</button></form></html>";
        return ResponseEntity.ok().header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer")
                .header("X-Content-Type-Options", "nosniff").header("Cross-Origin-Opener-Policy", "same-origin")
                .header("Cross-Origin-Resource-Policy", "same-origin")
                .header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action https://dev.kr-ccapi.hyundai.com 'self'")
                .contentType(new MediaType("text", "html", java.nio.charset.StandardCharsets.UTF_8)).body(html);
    }
    private static ResponseEntity.BodyBuilder response(int status) {
        return ResponseEntity.status(status).header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer")
                .header("X-Content-Type-Options", "nosniff").header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
                .contentType(new MediaType("text", "plain", java.nio.charset.StandardCharsets.UTF_8));
    }
}
