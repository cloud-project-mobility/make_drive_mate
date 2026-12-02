# 현대 실차 연결 준비 상태

확인일: 2026-12-02. 공식 공개 가이드와 저장소의 기존 실험 기록을 대조했다. 실계정 인증, 고객 동의, 실차 API는 이번 확인에서 실행하지 않았다.

## 현재 동작

- `HyundaiProvider`는 실차 구현 전이다. live 모드 `/vehicles/status`는 `503 provider_not_configured`, 연동 상태는 `configured=false`, `connected=false`, `live_verified=false`, `reason=implementation_pending`다.
- 환경 설정으로 허용된 **검증된 Google 세션**만 별도 Hyundai Mock을 사용할 수 있다. 이 계정은 실차/공식 Sample 경로로 전환하지 않는다. 다른 운영 계정에 Mock을 자동 제공하지 않는다. [Mock 계약](hyundai-mock-onboarding.md)
- Google 로그인과 Google Calendar 동의는 현대자동차 로그인·차량 접근 동의·개인정보 제3자 제공 동의를 대신하지 않는다.
- 기존 실험의 19개 API 승인 대조와 Sample 테스트 기록은 개인 OAuth 또는 실차 연결 성공 증거가 아니다. [기존 API 대조표](../experiments/hyundai-api-experiments/docs/API_MATRIX.md)

## 외부 선행조건

[공식 콘솔 가이드](https://developers.hyundai.com/web/v1/hyundai/guide_console)에 따르면 개발 프로젝트는 Client ID/Secret을 발급하며, 개발 차량은 본인 명의 커넥티드 서비스 계약 차량을 콘솔에서 활성화해야 한다. 일반 고객 대상 서비스는 상용화 승인 후 생성되는 별도 상용화 프로젝트의 설정과 자격증명을 사용한다.

콘솔에는 계정 API Redirect URL, 데이터 API Redirect URL, 데이터 API Callback URL을 각각 등록한다. 앱 서버의 실제 HTTPS 주소와 일치해야 한다. Client Secret과 사용자 토큰은 서버에만 보관한다. 활성화된 시험 차량과 동의할 사용자 없이 종단간 실차 검증을 완료할 수 없다.

## 공식 연결 순서와 경로

[공식 API 활용 가이드](https://developers.hyundai.com/web/v1/hyundai/guide_api)는 다음 순서를 명시한다. 계정 API 호스트는 `https://prd.kr-ccapi.hyundai.com`, 개발 데이터 API 호스트는 `https://dev.kr-ccapi.hyundai.com`이다. 상용 데이터 호스트는 승인 프로젝트의 규격으로 확인한다.

| 단계 | 공식 경로 / 계약 | 서버가 확인할 내용 |
|---|---|---|
| 현대 계정 로그인·차량 선택 | `GET /api/v1/user/oauth2/authorize` (`client_id`, `redirect_uri`, `response_type=code`, `state`) | 앱 계정·세션과 연결한 단기 1회 state. 사용자가 승인한 차량만 접근 가능하며 공유 차량은 목록에 표시되지 않는다는 공식 안내가 있다. |
| 사용자 토큰 교환·갱신·삭제 | `POST /api/v1/user/oauth2/token`, Basic 인증, form-urlencoded | `grant_type=authorization_code`와 code/redirect_uri; refresh_token으로 갱신; 삭제는 `grant_type=delete`. Google 토큰과 별개로 암호화 보관한다. |
| 사용자 식별 | `GET /api/v1/user/profile`, Bearer 사용자 토큰 | 현대 사용자 ID를 앱 계정에 매핑. 불필요한 프로필 정보는 저장하지 않는다. |
| 개인정보 제3자 제공 동의 | `POST /api/v1/car-service/terms/agreement`, form-urlencoded `token`(Bearer 값), `state` | 동의 화면 연결 후 데이터 Redirect URL의 userId/state 확인. 계정 OAuth state와 별도 1회 트랜잭션으로 관리한다. |
| 승인 차량 목록 | `GET /api/v1/car/profile/carlist`, Bearer 사용자 토큰 | 반환된 `carId`에 대해서만 이후 조회. 클라이언트 임의 carId를 허용하지 않는다. |
| 누적거리·상태 | `GET /api/v1/car/status/:carId/odometer`, `/dte`; `/api/v1/car/status/warning/:carId/...` | msgId/오류/단위 검증. 누적거리는 절대값이며 앱 기록에 합산하지 않는다. 제공 시각의 시간대가 확인되지 않으면 관측시각을 추정하지 않는다. |
| 동의 철회 | `GET /api/v1/car-service/terms/reject` | GET이어도 변경 작업이다. 연결 해제 요청 시에만 사용하며 이번 조사에서 호출하지 않았다. |
| 차량 삭제·연결 해지·동의 철회 통지 | 현대가 등록된 Callback URL로 POST | type(account/vehicle/agreement), action(delete/reject), userId/carId 등. 발신자 인증·서명 검증 방법은 공개 자료에서 확인하지 못했으므로 제공자 확인이 필요하다. |

세부 규격: [토큰](https://developers.hyundai.com/web/v1/hyundai/specification/account/account_token), [사용자](https://developers.hyundai.com/web/v1/hyundai/specification/account/account_profile), [제3자 동의](https://developers.hyundai.com/web/v1/hyundai/specification/data/service_agreement), [차량 목록](https://developers.hyundai.com/web/v1/hyundai/specification/data/carprofile_carlist), [누적거리](https://developers.hyundai.com/web/v1/hyundai/specification/data/status_odometer), [철회 통지](https://developers.hyundai.com/web/v1/hyundai/specification/data/partner_deletecallback). 상세 경로는 기존 로컬 공개 규격 대조 기록과 함께 검토했다. 이번 웹 재조회에서 일부 세부 규격 페이지는 502를 반환했다.

## 필요한 구현 범위

현재의 503을 실제 연동으로 바꾸려면 다음을 함께 구현해야 한다.

1. 현대 전용 OAuth 클라이언트와 설정, 허용된 HTTPS 호스트 및 redirect 검증.
2. 세션에 묶인 OAuth/제3자 동의 트랜잭션과 두 callback, 단기 state 만료·재사용 방지.
3. 암호화된 현대 토큰·계정·승인 차량 저장 및 갱신/철회 처리. Google 저장 레코드와 분리.
4. 계정 소유권을 검증하는 carlist/차량 상태 adapter와 실제 상태 출처 표시. Mock 전용 계정은 모든 실차 시작/동의/조회 경로에서 거절.
5. UI의 별도 현대 연결·동의·차량 선택·연결 해제 흐름, 서버 정책과 일치하는 활성 상태 표시.
6. 로컬 가짜 HTTP 응답을 이용한 만료·교차 계정·동의 전 접근·철회·오류 테스트, 이후 실제 시험 차량으로 동의와 상태 조회 검증.

예정 callback 경로는 기존 [서버 Provider 문서](../backend-spring/PROVIDERS.md)의 `/api/v1/integrations/hyundai/callback`, `/api/v1/integrations/hyundai/consent/callback`, `/api/v1/integrations/hyundai/events`다. **현재 동작하는 callback은 아니다.** 가짜 응답을 이용한 계약 테스트가 통과하더라도 실차 연결 완료 또는 상용화 승인으로 표시하지 않는다.
