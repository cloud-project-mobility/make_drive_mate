package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Map;
import java.util.Set;
import java.time.Instant;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.ResponseCookie;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/web-push")
class WebDriveReminders {
    private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(WebDriveReminders.class);
    private static final long MINUTE = 60000L;
    private final java.util.concurrent.ThreadPoolExecutor trafficWorkers = new java.util.concurrent.ThreadPoolExecutor(
        0, 1, 30, java.util.concurrent.TimeUnit.SECONDS, new java.util.concurrent.SynchronousQueue<>());
    @org.springframework.beans.factory.annotation.Value("${drivemate.traffic-trigger-sha256:}") private String triggerHash;
    @org.springframework.beans.factory.annotation.Value("${AWS_REGION:}") private String region;
    private static final String SEOUL_TRIGGER_HASH = "acce949d219df83379e260d199898f3f890bdf42a05858edb4d23d41349dd980";
    @jakarta.annotation.PreDestroy void stopWorkers() { trafficWorkers.shutdownNow(); }
    private final com.drivemate.api.providers.KakaoProvider kakao;
    private final Auth accounts;
    private final Store store;
    private final JdbcTemplate db;
    private final TransactionTemplate transactions;
    private final WebPushSender sender;
    private final ObjectMapper json;

    WebDriveReminders(Auth accounts, Store store, JdbcTemplate db, TransactionTemplate transactions, WebPushSender sender, ObjectMapper json, com.drivemate.api.providers.KakaoProvider kakao) {
        this.kakao = kakao;
        this.accounts = accounts;
        this.store = store;
        this.db = db;
        this.transactions = transactions;
        this.sender = sender;
        this.json = json;
    }

    record Request(String token, String device, String id, String kind, String title, String location,
                   long time, String endpoint, String p256dh, String auth, Plan route) {}
    record Point(double longitude, double latitude) {
        Map<String,Object> coordinates() { return Map.of("longitude",longitude,"latitude",latitude); }
        boolean valid() {
            return Double.isFinite(longitude) && Math.abs(longitude)<=180 && Double.isFinite(latitude) && Math.abs(latitude)<=90;
        }
    }
    record Plan(Point origin, Point destination, long arrival, int walk, int buffer) {
        long driving(long departure) { return arrival - departure - (walk + buffer) * MINUTE; }
        void validate(Request request) {
            long drive = driving(request.time());
            if (!"plan".equals(request.kind()) || origin == null || destination == null ||
                !origin.valid() || !destination.valid() || origin.equals(destination) ||
                arrival <= request.time() || arrival > request.time()+1800*MINUTE ||
                walk < 0 || walk > 180 || buffer < 0 || buffer > 180 || drive < MINUTE || drive > 1440 * MINUTE)
                throw ApiException.invalid();
        }
        long checkTime(long departure, long now) {
            long lead = Math.max(30 * MINUTE, Math.min(180 * MINUTE, driving(departure)));
            return Math.max(now, departure - lead);
        }
    }
    record Resume(String token, String account) {}
    record Cancellation(String device, String id) {}

    @GetMapping("/key")
    Map<String,String> key(HttpServletRequest request) {
        accounts.require(request);
        return Map.of("publicKey", sender.publicKey());
    }

    private static void uuid(String value) {
        if (value == null || !value.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")) throw ApiException.invalid();
    }

    private static void string(String value, int max) {
        if (value == null || value.isBlank() || value.length() > max || value.chars().anyMatch(Character::isISOControl))
            throw ApiException.invalid();
    }

    private static byte[] key(String value, int size) {
        try {
            if (value != null && value.length() <= 100) {
                byte[] bytes = Base64.getUrlDecoder().decode(value);
                if (bytes.length == size) return bytes;
            }
        } catch (IllegalArgumentException ignored) { }
        throw ApiException.invalid();
    }

    @PostMapping("/schedule")
    Map<String,String> schedule(@RequestBody Request r, HttpServletRequest request, HttpServletResponse response) {
        String uid = (String) accounts.requireProvider(request).get("id");
        long now = System.currentTimeMillis();
        uuid(r.device()); uuid(r.token()); string(r.id(),400); string(r.title(),200); string(r.location(),160);
        if (r.kind() == null || !Set.of("plan","calendar").contains(r.kind()) ||
                ("calendar".equals(r.kind()) && !r.id().startsWith("calendar/" + uid + "/")) ||
                r.time() <= now || r.time() > now + 366L * 86400000) throw ApiException.invalid();
        WebPushSender.endpoint(r.endpoint());
        if (key(r.p256dh(),65)[0] != 4) throw ApiException.invalid();
        key(r.auth(),16);
        if (r.route() != null) r.route().validate(r);
        String plan = null;
        if (r.route() != null && r.time() - now > 11 * MINUTE) {
            try { plan = json.writeValueAsString(r.route()); }
            catch (com.fasterxml.jackson.core.JsonProcessingException e) { throw ApiException.invalid(); }
        }
        String routePlan = plan;
        long due = routePlan == null ? Math.max(now,r.time()-10*MINUTE) : r.route().checkTime(r.time(),now);
        transactions.executeWithoutResult(tx -> {
            db.queryForObject("SELECT id FROM accounts WHERE id=? FOR UPDATE", String.class, uid);
            db.update("DELETE FROM web_drive_reminders WHERE user_id=? AND device=? AND reminder_id=?", uid,r.device(),r.id());
            if (db.queryForObject("SELECT count(*) FROM web_drive_reminders WHERE user_id=?", Integer.class, uid) >= 300)
                throw new ApiException("reminder_limit","등록된 알림이 많아요. 사용하지 않는 알림을 해제해 주세요.",429);
            db.update("INSERT INTO web_drive_reminders(token,user_id,device,reminder_id,kind,title,destination,event_at,due_at,endpoint,public_key,auth_key,route_plan) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    r.token(),uid,r.device(),r.id(),r.kind(),r.title(),r.location(),r.time(),due,r.endpoint(),r.p256dh(),r.auth(),routePlan);
        });
        if ("same-origin".equals(request.getHeader("Sec-Fetch-Site"))) {
            var session = accounts.requireSession(request);
            var cookie = ResponseCookie.from("drivemate_push_session",accounts.token(request))
                    .httpOnly(true).secure(true).sameSite("Strict").path("/api/v1/web-push/resume")
                    .maxAge(Math.max(1, (session.expiresAt()-now)/1000)).build();
            response.addHeader("Set-Cookie",cookie.toString());
        }
        return Map.of("token", r.token());
    }

    @PostMapping("/resume")
    Map<String,Object> resume(@RequestBody Resume action,
            @CookieValue(name="drivemate_push_session",defaultValue="") String cookie, HttpServletRequest request) {
        uuid(action.token());
        if (!"same-origin".equals(request.getHeader("Sec-Fetch-Site")) || cookie.isBlank())
            throw new ApiException("unauthorized","다시 로그인해 주세요.",401);
        var session = store.authenticateSession(cookie);
        long now = System.currentTimeMillis();
        if (!session.userId().equals(action.account()) || db.update(
                "DELETE FROM web_drive_reminders WHERE token=? AND user_id=? AND event_at BETWEEN ? AND ?",
                action.token(),session.userId(),now-3600000,now+600000) != 1)
            throw new ApiException("expired_drive_action","알림에서 다시 열거나 로그인해 주세요.",403);
        return Map.of("access_token",cookie,"token_type","bearer","user",store.authenticate(cookie),
                "expires_at",Instant.ofEpochMilli(session.expiresAt()).toString());
    }

    @PostMapping("/cancel")
    Map<String,Boolean> cancel(@RequestBody Cancellation c, HttpServletRequest request) {
        String uid = (String) accounts.require(request).get("id");
        uuid(c.device());
        if (c.id() == null) db.update("DELETE FROM web_drive_reminders WHERE user_id=? AND device=?",uid,c.device());
        else {
            string(c.id(),400);
            db.update("DELETE FROM web_drive_reminders WHERE user_id=? AND device=? AND reminder_id=?",uid,c.device(),c.id());
        }
        return Map.of("cancelled",true);
    }

    private record Delivery(String token,String account,String id,String kind,String title,String location,
                            long time,String endpoint,String key,String auth,String routePlan) {}

    @Scheduled(fixedDelay=3000)
    void deliverDue() {
        long now = System.currentTimeMillis();
        var due = db.query("SELECT * FROM web_drive_reminders WHERE due_at<=? AND (route_plan IS NULL OR event_at<=?) ORDER BY due_at LIMIT 32",
                WebDriveReminders::delivery,now,now+10*MINUTE);
        for (Delivery d : due) deliver(d);
    }

    private static Delivery delivery(java.sql.ResultSet r, int row) throws java.sql.SQLException {
        return new Delivery(r.getString("token"),r.getString("user_id"),r.getString("reminder_id"),
                    r.getString("kind"),r.getString("title"),r.getString("destination"),r.getLong("event_at"),
                    r.getString("endpoint"),r.getString("public_key"),r.getString("auth_key"),r.getString("route_plan"));
    }

    @PostMapping("/traffic-tick")
    @org.springframework.web.bind.annotation.ResponseStatus(org.springframework.http.HttpStatus.ACCEPTED)
    void trafficTick(@RequestHeader(value="X-DriveMate-Trigger",defaultValue="") String token) throws java.security.NoSuchAlgorithmException {
        String expected = triggerHash.isBlank() && "ap-northeast-2".equals(region) ? SEOUL_TRIGGER_HASH : triggerHash;
        if (token.length() < 32 || token.length() > 256 || !expected.matches("[0-9a-f]{64}") ||
            !java.security.MessageDigest.isEqual(java.util.HexFormat.of().parseHex(expected),
                java.security.MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8))))
            throw new ApiException("unauthorized","권한을 확인해 주세요.",401);
        try {
            trafficWorkers.execute(() -> {
                var due = db.query("SELECT * FROM web_drive_reminders WHERE route_plan IS NOT NULL AND due_at<=? ORDER BY due_at LIMIT 16",
                        WebDriveReminders::delivery,System.currentTimeMillis());
                for (Delivery d : due) refresh(d);
            });
        } catch (java.util.concurrent.RejectedExecutionException alreadyRunning) { /* An earlier tick is still processing. */ }
    }

    void refresh(Delivery d) {
        long now = System.currentTimeMillis(), lease = now + MINUTE;
        if (db.update("UPDATE web_drive_reminders SET due_at=? WHERE token=? AND route_plan IS NOT NULL AND due_at<=?",
                lease,d.token(),now) != 1) return;
        long departure = d.time();
        try {
            if (now < departure - 10 * MINUTE) {
                Plan plan = json.readValue(d.routePlan(), Plan.class);
                var route = kakao.plannedRoute(plan.origin().coordinates(),plan.destination().coordinates(),
                        Instant.ofEpochMilli(plan.arrival()),(plan.walk()+plan.buffer())*60L);
                long minutes = (((Number)route.get("duration_s")).longValue()+59)/60;
                long suggested = plan.arrival() - (minutes + plan.walk() + plan.buffer()) * MINUTE;
                // Keep the earlier departure when traffic improves; act immediately if the new buffer is already gone.
                departure = Math.min(departure,Math.max(System.currentTimeMillis()+5000,suggested));
            }
        } catch (Exception unavailable) {
            LOG.info("Departure traffic unavailable; retaining scheduled reminder: {}",unavailable.getClass().getSimpleName());
        }
        db.update("UPDATE web_drive_reminders SET route_plan=NULL,event_at=?,due_at=? WHERE token=? AND due_at=?",
                departure,Math.max(System.currentTimeMillis(),departure-10*MINUTE),d.token(),lease);
    }

    private void deliver(Delivery d) {
        long now = System.currentTimeMillis();
        // Claim only the current version. A crashed ECS task's claim becomes runnable again.
        if (db.update("UPDATE web_drive_reminders SET due_at=? WHERE token=? AND due_at<=?",now+30000,d.token(),now) != 1) return;
        if (d.time() + 15000 < now) { remove(d.token()); return; }
        try {
            byte[] payload = json.writeValueAsString(Map.of("token",d.token(),"account",d.account(),"id",d.id(),
                    "kind",d.kind(),"title",d.title(),"location",d.location(),"time",d.time())).getBytes(StandardCharsets.UTF_8);
            int ttl = (int)Math.max(1, Math.min(600,(d.time()-now)/1000));
            int status = sender.send(d.endpoint(),d.key(),d.auth(),payload,ttl);
            LOG.info("Web Push delivery status={}",status);
            // Keep the opaque click receipt for one hour after the event. The next pass expires it.
            if (status >= 200 && status < 300)
                db.update("UPDATE web_drive_reminders SET due_at=?,route_plan=NULL WHERE token=?",d.time()+3600000,d.token());
            else if (status == 404 || status == 410 || status == 400 || status == 413) remove(d.token());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception retryAfterLease) {
            LOG.warn("Web Push delivery will retry: {}",retryAfterLease.getClass().getSimpleName());
        }
    }

    private void remove(String token) { db.update("DELETE FROM web_drive_reminders WHERE token=?",token); }
}
