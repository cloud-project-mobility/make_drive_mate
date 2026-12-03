# Google 로그인과 Calendar 연동

**Google로 시작하기**는 Google 로그인과 캘린더 읽기 동의를 한 번의 OAuth 흐름으로 요청한다. `openid email profile`로 계정을 확인하고, `https://www.googleapis.com/auth/calendar.events.readonly`로 기본 캘린더를 읽는다. 캘린더를 거부해도 로그인은 가능하며 연결 성공으로 표시하지 않는다. 같은 Google 계정으로 이미 승인한 유효한 캘린더 연결은 유지할 수 있다.

Google의 고유 `sub`로 계정을 찾거나 생성하고, 제공된 이름·이름/성·프로필 사진·검증된 이메일을 갱신한다. 같은 이메일의 기존 DriveMate 계정은 자동 병합하지 않는다. 기존 계정으로 로그인한 뒤 **Google 계정 연결**을 선택해야 하며, 시작한 세션과 동일 이메일의 검증된 Google 계정을 함께 확인한다. Google-only 계정에는 사용 가능한 비밀번호를 만들지 않는다.

Google 로그인은 차량을 조회·생성하지 않는다. 기존 계정 차고와 사용자가 편집한 차량 이름·누적거리를 보존한다. 차량 정보 입력에서 **현대 계정 연동** 또는 **수기로 작성**을 선택한다. 허용된 검증 Google 계정의 현대 연동은 공식 개발자 Sample API를 명시적으로 조회하고, 제공된 누적거리와 샘플 출처를 표시한 뒤 사용자의 등록 버튼으로 저장한다. API에 없는 차종·연식은 직접 입력하며 차량 이름도 편집할 수 있다. 그 외 계정은 기존 현대 소유자 동의 흐름을 사용한다. 예전의 로컬 합성 Mock 차량 자동 등록은 제거했다.

캘린더 화면은 연결된 계정의 일정을 조회한다. 선택한 이벤트는 기기의 이동 계획으로 복사하며, 이후 Google 변경을 이미 복사한 계획에 자동 반영하지 않는다. Google 일정 생성·수정·삭제는 지원하지 않는다. 장소는 사용자가 목적지를 선택하기 전까지 자유 형식 문자열이다.

## API와 복귀 계약

| API                                        | 요청 / 응답                                                                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/auth/google/status`           | `{configured}`. 설정 여부이며 실계정 동의 성공을 뜻하지 않는다.                                                                                        |
| `POST /api/v1/auth/google/start`           | `{platform:"web"\|"native"}` → `{authorization_url,login_ticket,expires_in:600}`. platform 기본값 web.                                                 |
| `POST /api/v1/auth/google/link/start`      | 같은 요청. 기존 DriveMate Bearer 세션 필요.                                                                                                            |
| `POST /api/v1/auth/google/complete`        | `{login_ticket,return_code?}` → `{status:"pending"}` 또는 `{status:"complete",session,google_calendar:{connected},profile}`. 완료 결과는 한 번만 소비. |
| `GET /api/v1/integrations/google/callback` | 기존 경로 유지. 무작위 state로 로그인 또는 기존 캘린더 연결 흐름을 구분.                                                                               |

Spring 서버가 state, PKCE, nonce, Google ID token 검증과 암호화된 access/refresh token을 관리한다. Spring Security의 Nimbus JWT 검증기로 Google의 고정 HTTPS JWKS에서 서명을 확인하고 issuer·audience·authorized party·만료·nonce·검증된 이메일을 검사한다. Google token과 client secret은 앱에 반환하지 않는다. 별도 DriveMate 세션은 로그인 완료 뒤 네이티브 보안 저장소 또는 같은 출처 웹의 HttpOnly 쿠키로 유지한다. 재실행 때 서버 확인 후 계정 차고를 복원한다. 7일 미사용 또는 최초 유지 설정으로부터 30일이 지나면 다시 로그인한다. [원인·구현·검증](session-retention.md).

웹 시작 응답은 `drivemate_google_binding` 쿠키를 설정한다. `HttpOnly`, `SameSite=Lax`, `/api/v1` 경로와 HTTPS 배포의 `Secure`를 사용한다. callback과 완료 API 모두 시작한 브라우저의 쿠키를 검사한다. ticket만 아는 다른 브라우저는 세션을 받을 수 없다. 프런트는 Google 시작·완료 API에만 쿠키를 포함한다.

네이티브는 시스템 브라우저를 연다. 성공 페이지의 `drivemate://google-return?code=...` 링크는 서버가 생성한 별도 일회용 복귀 증명을 전달한다. Google authorization code/access token이 아니다. 앱은 메모리의 ticket과 복귀 증명을 함께 완료 API에 제출하며, ticket만으로는 세션을 받을 수 없다. 임의 redirect는 받지 않는다. 앱이 종료되어 ticket을 잃었으면 다시 로그인한다. 백그라운드에서는 조회를 쉬고 앱 복귀 후 재개한다.

요청은 10분 만료이며 state·완료 ticket·복귀 증명은 재사용할 수 없다. PKCE verifier와 nonce는 암호화하고 state·ticket·브라우저 바인딩·복귀 증명은 해시로 저장한다. callback은 한국어 상태 안내, 의미 있는 HTTP 상태, `no-store`, `no-referrer`, 제한된 CSP를 사용한다. Google code/state/error나 token을 HTML에 반영하지 않는다. 자체 일회용 증명만 고정 네이티브 복귀 링크에 포함한다.

`session.user`와 `/auth/me`는 세션별 `auth_provider`를 제공한다. Google에서 인증한 세션만 `auth_provider:"google"`, `google_sub`와 검증된 프로필을 갖는다. Google을 연결한 계정이어도 비밀번호로 발급한 세션은 `auth_provider:"password"`다.

## 캘린더 토큰

캘린더 권한과 지속 조회에 필요한 refresh token이 확인된 경우에만 연결을 저장한다. token은 AES-256-GCM으로 암호화하고 계정 ID에 결합한다. 로그인 grant는 Google subject도 기록한다. 새 refresh token을 반환하지 않는 재로그인은 **동일 subject의 기존 grant만** 재사용한다. 출처를 확인할 수 없는 이전 연결이나 다른 Google 계정의 token을 섞지 않는다.

만료 전 자동 갱신, Google 401 한 번 재시도, 연결 해제와 폐기를 유지한다. 권한 철회·refresh 만료 시 재동의가 필요하다. 권한이 없는 첫 로그인이나 지속 조회를 승인하지 않은 로그인은 `connected:false`다. 기존의 로그인 후 별도 캘린더 연결 API도 유지한다.

빈 `items` 페이지에서도 pagination을 따르고, 종일 날짜와 시각이 있는 일정의 instant를 보존하며 취소된 일정을 제외한다. 다중 서버 인스턴스로 확장하기 전에는 기존 갱신 로직에 DB 임대/분산 잠금이 필요하다.

## Google 및 배포 설정

`DRIVEMATE_PROVIDER_MODE=live`에서 `DRIVEMATE_GOOGLE_CLIENT_ID`, `DRIVEMATE_GOOGLE_CLIENT_SECRET`, `DRIVEMATE_GOOGLE_REDIRECT_URI`, `DRIVEMATE_TOKEN_ENCRYPTION_KEY`를 서버에 설정한다. 암호화 키는 무작위 32바이트의 URL-safe Base64이며, 기존 암호화 token이 있으면 기존 키를 유지한다.

Google Cloud에서 Calendar API, OAuth 동의 화면, 필요한 scope와 테스트 사용자/게시 상태를 설정한다. redirect URI는 앱/API 공개 origin의 정확한 `/api/v1/integrations/google/callback`이다. HTTPS 또는 로컬 loopback HTTP만 허용하며 다른 경로·query·fragment·사용자 정보는 거절한다. 앱 검증과 테스트 사용자 제한은 Google 설정에서 별도로 확인한다.

웹의 API origin과 callback origin은 같아야 바인딩 쿠키가 전달된다. `/api/*` CDN/프록시는 쿠키, callback query, Authorization과 Set-Cookie를 전달하고 캐시하지 않아야 한다. Google API의 credential CORS는 서버에 허용한 origin에만 적용한다.

ECS에서는 Secrets Manager JSON에 네 값을 저장하고 task execution role에 읽기 권한 및 필요시 KMS 복호화 권한을 부여한다. 기존 GitHub Actions를 쓰면 Repository Variable `GOOGLE_CALENDAR_SECRET_ARN`에 비밀 ARN을 지정해 다음 task 정의에 네 필드를 주입한다. GitHub Secrets만 설정해도 AWS에 값이 복사되는 것은 아니다. 새 환경은 해당 환경용 secret과 redirect URI를 사용한다.

## 검증

```bash
backend-spring/mvnw -Dtest=GoogleLoginTests,GoogleLoginApiTest,GoogleIntegrationTests test
npx tsx --test src/domain/googleLogin.test.ts
```

합성 서명 ID token으로 nonce/audience/issuer/이메일/만료, 웹 쿠키, 네이티브 복귀 증명, 계정 연결, 캘린더 거부, refresh 보존, 동시 완료/재사용, callback 정보 비노출을 검사한다. 고정 응답 브라우저 테스트는 UI 계약만 검증한다. 이를 실제 Google 동의나 iOS/Android 실기기 성공으로 표현하지 않는다. 배포 후 사용자가 동의를 직접 완료하고 프로필·캘린더 제목/시각·앱 복귀를 확인해야 한다.

출처: [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect), [Google web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [Calendar scopes](https://developers.google.com/workspace/calendar/api/auth), [Calendar event listing](https://developers.google.com/workspace/calendar/api/v3/reference/events/list), [Spring JWT verification](https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/jwt.html).
