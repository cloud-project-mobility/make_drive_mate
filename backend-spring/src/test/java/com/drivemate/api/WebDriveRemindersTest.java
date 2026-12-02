package com.drivemate.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@SpringBootTest(properties="spring.datasource.url=jdbc:h2:mem:drivepush;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1")
class WebDriveRemindersTest {
    @Autowired WebDriveReminders reminders;
    @Autowired Store store;
    @Autowired JdbcTemplate db;
    @Autowired ObjectMapper json;
    @MockitoSpyBean WebPushSender sender;
    @MockitoSpyBean com.drivemate.api.providers.KakaoProvider kakao;

    @Test void scheduledTrafficTickBringsLongTripReminderForwardOnlyOnce() throws Exception {
        String key = UUID.randomUUID().toString();
        String digest = java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256")
            .digest(key.getBytes(StandardCharsets.UTF_8)));
        org.springframework.test.util.ReflectionTestUtils.setField(reminders,"triggerHash",digest);
        assertThatThrownBy(() -> reminders.trafficTick("")).isInstanceOf(ApiException.class);
        long departure = System.currentTimeMillis()+60*60000L, arrival = departure+260*60000L;
        var route = new WebDriveReminders.Plan(new WebDriveReminders.Point(129,35),new WebDriveReminders.Point(127,37),arrival,10,10);
        assertThat(route.checkTime(departure,0)).isEqualTo(departure-180*60000L);
        var session = store.register(UUID.randomUUID()+"@example.test","test-password-1234");
        var request = new MockHttpServletRequest();
        request.addHeader("Authorization","Bearer "+session.get("access_token"));
        String token = UUID.randomUUID().toString();
        doReturn(Map.of("duration_s",270*60L)).when(kakao).plannedRoute(anyMap(),anyMap(),any(),eq(1200L));
        var input = new WebDriveReminders.Request(token,UUID.randomUUID().toString(),"trip","plan","시험","서울",
            departure,"https://updates.push.services.mozilla.com/wpush/v2/example",sender.publicKey(),
            Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[16]),route);
        reminders.schedule(input,request,new MockHttpServletResponse());
        reminders.trafficTick(key);
        long timeout = System.nanoTime()+5_000_000_000L;
        while (db.queryForObject("SELECT route_plan FROM web_drive_reminders WHERE token=?",String.class,token)!=null &&
                System.nanoTime()<timeout) Thread.sleep(20);
        long next = departure-30*60000L;
        assertThat(db.queryForObject("SELECT event_at FROM web_drive_reminders WHERE token=?",Long.class,token)).isEqualTo(next);
        assertThat(db.queryForObject("SELECT due_at FROM web_drive_reminders WHERE token=?",Long.class,token)).isEqualTo(next-10*60000L);
        reminders.trafficTick(key);
        verify(kakao,times(1)).plannedRoute(anyMap(),anyMap(),any(),eq(1200L));
    }


    @Test void encryptedDeliveryAndAccountScopedClickSurviveClosingTheSchedulingPage() throws Exception {
        var session = store.register(UUID.randomUUID()+"@example.test","test-password-1234");
        String cookie = (String) session.get("access_token");
        String account = (String)store.authenticate(cookie).get("id");
        var request = new MockHttpServletRequest();
        request.addHeader("Authorization","Bearer "+cookie);
        request.addHeader("Sec-Fetch-Site","same-origin");
        String device = UUID.randomUUID().toString(), token = UUID.randomUUID().toString();
        String key = sender.publicKey();
        assertThat(new WebPushSender(db).publicKey()).isEqualTo(key);
        String endpoint = "https://updates.push.services.mozilla.com/wpush/v2/example";
        String secret = Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[16]);
        byte[] body = "시청 미팅".getBytes(StandardCharsets.UTF_8);
        var outgoing = sender.prepare(endpoint,key,secret,body,600);
        assertThat(outgoing.headers().firstValue("Content-Encoding")).contains("aes128gcm");
        assertThat(outgoing.headers().firstValue("Authorization").orElseThrow()).startsWith("vapid t=");
        assertThat(outgoing.bodyPublisher().orElseThrow().contentLength()).isGreaterThan(body.length);

        long event = System.currentTimeMillis()+700000;
        var input = new WebDriveReminders.Request(token,device,"calendar/"+account+"/evt","calendar","시청 미팅","서울시청",event,endpoint,key,secret,null);
        var res = new MockHttpServletResponse();
        reminders.schedule(input,request,res);
        reminders.schedule(input,request,res);
        assertThat(res.getHeader("Set-Cookie")).contains("HttpOnly","Secure","SameSite=Strict","Path=/api/v1/web-push/resume");
        assertThat(db.queryForObject("SELECT due_at FROM web_drive_reminders WHERE token=?",Long.class,token)).isEqualTo(event-600000);
        doReturn(201).when(sender).send(eq(endpoint),eq(key),eq(secret),any(byte[].class),anyInt());
        db.update("UPDATE web_drive_reminders SET due_at=0,event_at=? WHERE token=?",System.currentTimeMillis()+599000,token);
        reminders.deliverDue(); reminders.deliverDue();
        var payload = org.mockito.ArgumentCaptor.forClass(byte[].class);
        verify(sender,times(1)).send(eq(endpoint),eq(key),eq(secret),payload.capture(),anyInt());
        assertThat(json.readTree(payload.getValue()).path("location").asText()).isEqualTo("서울시청");
        assertThatThrownBy(() -> reminders.resume(new WebDriveReminders.Resume(token,"other"),cookie,request)).isInstanceOf(ApiException.class);
        assertThat(reminders.resume(new WebDriveReminders.Resume(token,account),cookie,request).get("access_token")).isEqualTo(cookie);
        assertThatThrownBy(() -> reminders.resume(new WebDriveReminders.Resume(token,account),cookie,request)).isInstanceOf(ApiException.class);
        reminders.schedule(input,request,res);
        reminders.cancel(new WebDriveReminders.Cancellation(device,input.id()),request);
        assertThat(db.queryForObject("SELECT count(*) FROM web_drive_reminders WHERE token=?",Integer.class,token)).isZero();
        assertThatThrownBy(() -> WebPushSender.endpoint("https://example.invalid/send")).isInstanceOf(ApiException.class);
    }
}
