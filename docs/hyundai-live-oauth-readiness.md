# 현대 실차 연결 준비 상태

확인일: 2026-12-02. 공식 공개 가이드와 저장소의 기존 실험 기록을 대조했다. 실계정 인증, 고객 동의, 실차 API는 이번 확인에서 실행하지 않았다.

## 현재 동작

- 병합된 `HyundaiOwnerIntegration`은 별도 현대 로그인·차량 접근 동의·제3자 동의·8자리 확인 코드·차량 목록·누적거리 가져오기 경로를 제공한다. 명시적 환경 설정과 실제 사용자 동의가 필요하다. 설정이 없으면 owner 경로는 `503 hyundai_owner_unconfigured`다.
- 범용 `/vehicles/status`는 live 상세 상태 제공을 지원하지 않는다. 실제 차량 등록은 `/integrations/hyundai/vehicles/{id}/import` 경로를 사용한다. 연동 상태의 `configured`는 설정 형식의 준비 여부이며 `connected`/`live_verified`로 실차 성공을 보증하지 않는다.
- 환경 설정으로 허용된 **검증된 Google 세션**만 별도 Hyundai Mock을 사용할 수 있다. 이미 Google로 검증된 허용 계정은 비밀번호 세션으로 다시 로그인해도 실차/공식 Sample 경로로 전환하지 못한다. Mock 데이터를 가져올 때는 여전히 Google 세션이 필요하다. 다른 운영 계정에 Mock을 자동 제공하지 않는다. [Mock 계약](hyundai-mock-onboarding.md)
- Google 로그인과 Google Calendar 동의는 현대자동차 로그인·차량 접근 동의·개인정보 제3자 제공 동의를 대신하지 않는다.
- 기존 실험의 19개 API 승인 대조와 Sample 테스트 기록은 개인 OAuth 또는 실차 연결 성공 증거가 아니다. [기존 API 대조표](../experiments/hyundai-api-experiments/docs/API_MATRIX.md)

## 외부 선행조건

[공식 콘솔 가이드](https://developers.hyundai.com/web/v1/hyundai/guide_console)에 따르면 개발 프로젝트는 Client ID/Secret을 발급하며, 개발 차량은 본인 명의 커넥티드 서비스 계약 차량을 콘솔에서 활성화해야 한다. 일반 고객 대상 서비스는 상용화 승인 후 생성되는 별도 상용화 프로젝트의 설정과 자격증명을 사용한다.

콘솔에는 계정 API Redirect URL, 데이터 API Redirect URL, 데이터 API Callback URL을 각각 등록한다. 앱 서버의 실제 HTTPS 주소와 일치해야 한다. Client Secret은 서버에만 보관한다. 접근 토큰은 서버에 암호화 보관하며, 현대의 동의 form POST에 필요한 단기 토큰만 캐시 금지·외부 스크립트 금지인 임시 브라우저 페이지에 전달한다. 앱 JSON 응답·로컬 저장소에는 넣지 않는다. 활성화된 시험 차량과 동의할 사용자 없이 종단간 실차 검증을 완료할 수 없다.

## 공식 연결 순서와 경로

[공식 API 활용 가이드](https://developers.hyundai.com/web/v1/hyundai/guide_api)는 다음 순서를 명시한다. 계정 API 호스트는 `https://prd.kr-ccapi.hyundai.com`, 개발 데이터 API 호스트는 `https://dev.kr-ccapi.hyundai.com`이다. 상용 데이터 호스트는 승인 프로젝트의 규격으로 확인한다.

| 단계 | 공식 경로 / 계약 | 계약·현재 처리 |
|---|---|---|
| 현대 계정 로그인·차량 선택 | `GET /api/v1/user/oauth2/authorize` (`client_id`, `redirect_uri`, `response_type=code`, `state`) | 앱 계정·세션과 연결한 단기 1회 state. 사용자가 승인한 차량만 접근 가능하며 공유 차량은 목록에 표시되지 않는다는 공식 안내가 있다. |
| 사용자 토큰 교환·갱신·삭제 | `POST /api/v1/user/oauth2/token`, Basic 인증, form-urlencoded | `grant_type=authorization_code`와 code/redirect_uri; refresh_token으로 갱신; 삭제는 `grant_type=delete`. 현재 구현은 Google 토큰과 별개로 접근 토큰만 암호화하고 최대 10분 사용한다. refresh/delete 자동화는 구현하지 않는다. |
| 사용자 식별 | `GET /api/v1/user/profile`, Bearer 사용자 토큰 | 공식 제공 경로이나 현재 등록 adapter는 별도 프로필 API를 호출하지 않는다. |
| 개인정보 제3자 제공 동의 | `POST /api/v1/car-service/terms/agreement`, form-urlencoded `token`(Bearer 값), `state` | 동의 화면 연결 후 데이터 Redirect URL의 userId/state 확인. 현재 구현은 동일 callback URL에서 phase와 별도 1회 state로 OAuth 단계와 동의 단계를 구분한다. |
| 승인 차량 목록 | `GET /api/v1/car/profile/carlist`, Bearer 사용자 토큰 | 반환된 `carId`에 대해서만 이후 조회. 클라이언트 임의 carId를 허용하지 않는다. 현재 구현은 계정에 묶인 해시 ID로 원본 carId를 숨긴다. |
| 누적거리·상태 | `GET /api/v1/car/status/:carId/odometer`, `/dte`; `/api/v1/car/status/warning/:carId/...` | msgId/오류/단위 검증. 누적거리는 절대값이며 앱 기록에 합산하지 않는다. 제공 시각의 시간대가 확인되지 않으면 관측시각을 추정하지 않는다. |
| 동의 철회 | `GET /api/v1/car-service/terms/reject` | GET이어도 변경 작업이다. 현재 등록 adapter에는 이 철회 요청을 구현하지 않았고 이번 조사에서 호출하지 않았다. |
| 차량 삭제·연결 해지·동의 철회 통지 | 현대가 등록된 Callback URL로 POST | type(account/vehicle/agreement), action(delete/reject), userId/carId 등. 현재 수신 callback은 미구현이다. 발신자 인증·서명 검증 방법은 공개 자료에서 확인하지 못했으므로 제공자 확인이 필요하다. |

세부 규격: [토큰](https://developers.hyundai.com/web/v1/hyundai/specification/account/account_token), [사용자](https://developers.hyundai.com/web/v1/hyundai/specification/account/account_profile), [제3자 동의](https://developers.hyundai.com/web/v1/hyundai/specification/data/service_agreement), [차량 목록](https://developers.hyundai.com/web/v1/hyundai/specification/data/carprofile_carlist), [누적거리](https://developers.hyundai.com/web/v1/hyundai/specification/data/status_odometer), [철회 통지](https://developers.hyundai.com/web/v1/hyundai/specification/data/partner_deletecallback). 상세 경로는 기존 로컬 공개 규격 대조 기록과 함께 검토했다. 이번 웹 재조회에서 일부 세부 규격 페이지는 502를 반환했다.

## 현재 adapter 활성화와 남은 확인

서버 환경 설정은 `DRIVEMATE_HYUNDAI_OWNER_ENABLED=true`, `HYUNDAI_CLIENT_ID`, `HYUNDAI_CLIENT_SECRET`, `HYUNDAI_REDIRECT_URI`, `HYUNDAI_TOKEN_ENCRYPTION_KEY`다. 전용 암호화 키는 32바이트 URL-safe Base64다. 전역 `disconnected` 모드는 외부 호출을 차단한다. 현재 데이터 호스트는 개발 호스트로 고정되어 있으므로, 상용 서비스는 승인된 계약과 호스트를 재확인해야 한다.

계정 API와 데이터 API의 Redirect URL 두 곳에 동일한 `https://<서비스 호스트>/api/v1/integrations/hyundai/callback`을 등록한다. 구현 경로는 다음과 같다.

- 앱 세션 `POST /api/v1/integrations/hyundai/authorize` → 현대 로그인과 차량 선택 → callback에서 토큰 교환.
- callback 임시 HTML의 버튼 → 현대 동의 URL로 접근 토큰과 별도 state를 form POST → 같은 callback에서 승인 차량 목록 확인 → 8자리 확인 코드 표시.
- 원래 앱 계정 `POST /api/v1/integrations/hyundai/confirm` → 코드 검증 → `GET /api/v1/integrations/hyundai/vehicles` → 선택한 차량의 `POST /api/v1/integrations/hyundai/vehicles/{id}/import`.

접근 토큰은 `hyundai_owner_sessions`에 AES-GCM 암호화해 최대 10분 보관하며 refresh token은 저장하지 않는다. 계정/차량 격리, 확인 코드 5회 제한, state 재사용 차단, 가져오기 시 권한 재확인, 중복 등록·누적거리 감소 방지가 구현돼 있다. Mock 전용 계정은 시작/동의 callback/확인/차량 목록/가져오기를 모두 차단한다. 연식과 연료를 임의로 추정하지 않는다.

현재 제공 범위는 동의 후 차량 등록과 누적거리 가져오기다. 지속적 실차 상태 동기화, 토큰 자동 갱신·삭제, 제공자 철회 통지 수신은 제공 범위에 포함하지 않는다. 실제 고객 동의·실차 조회, 현대 상용 승인·상용 호스트, 철회 통지의 발신 인증은 별도 검증이 남아 있다. 고객의 실제 연결을 완료했다고 표시하려면 실제 차량 시험 근거가 필요하다.

[서버 Provider 문서](../backend-spring/PROVIDERS.md)와 `HyundaiOwnerApiTest`/`HyundaiOwnerClientTest`는 현재 adapter 계약을 설명하고 합성 응답으로 검증한다. 이 테스트는 실제 고객 연결 또는 상용 승인 증거가 아니다.
