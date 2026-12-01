# Google Calendar integration

### ECS 배포 설정

AWS Secrets Manager의 JSON 비밀에 `DRIVEMATE_GOOGLE_CLIENT_ID`, `DRIVEMATE_GOOGLE_CLIENT_SECRET`, `DRIVEMATE_GOOGLE_REDIRECT_URI`, `DRIVEMATE_TOKEN_ENCRYPTION_KEY`를 저장합니다. 암호화 키는 32바이트를 URL-safe Base64로 인코딩한 값이며 기존 토큰이 있는 서비스는 기존 키를 유지합니다. ECS task execution role에 이 비밀을 읽을 권한과 필요시 해당 KMS 키 복호화 권한을 부여합니다.

GitHub Actions의 Repository **Variables**에 `GOOGLE_CALENDAR_SECRET_ARN`으로 전체 비밀 ARN을 등록합니다. 다음 ECS 배포 때 API 컨테이너가 네 필드를 읽습니다. 변수가 비어 있으면 기존 task 설정을 사용합니다. GitHub의 Repository Secrets 값은 AWS에 자동 복사되지 않습니다. 배포 후 APK에서 로그인하고 외부 서비스 연결에서 Google 동의를 완료한 뒤 이동 계획에 테스트 일정을 가져와 제목과 시간을 확인합니다.

DriveMate connects a user's primary Google Calendar with the single `calendar.events.readonly` permission. Google authorization is separate from DriveMate login. A selected event is copied into a local travel plan; later Google changes do not automatically update that plan, and DriveMate does not write events to Google.

The Spring backend owns OAuth state, PKCE, encrypted access/refresh tokens, refresh and revocation. Authorization returns a Google consent URL. The exact registered redirect is `/api/v1/integrations/google/callback` on the API's public origin (HTTPS, or HTTP loopback for local development). Query strings, fragments, credentials in the URL, and other paths are rejected as configuration errors.

The callback renders a Korean success or recovery page with a meaningful HTTP status, no caching, no referrer, and no scripts or external resources. It never reflects the authorization code, state, or raw provider response. Users return to the original app window, preserving the app's in-memory login. A new login flow or arbitrary callback redirect would introduce a separate identity/navigation contract and is deliberately not used.

Calendar retrieval follows pagination even when a page has no `items`, distinguishes malformed explicit collections from omitted empty collections, preserves all-day dates and timed-event instants, and excludes cancelled events. Google event locations remain free text until the user selects a route destination.

Reference: [Google web-server authorization](https://developers.google.com/identity/protocols/oauth2/web-server), [Calendar event listing](https://developers.google.com/workspace/calendar/api/v3/reference/events/list).
