# 외부 서비스 연동 (Spring)

기존 `/api/v1` 계약을 Java 서비스로 구현했다. Python HTTP 프록시는 사용하지 않는다.

| 서비스 | 기본 예시 모드 | 실제 연결 경로 | 검증 범위 |
|---|---|---|---|
| Kakao | 직접 만든 장소 3곳·경로 2종 | Local 검색, Mobility 길찾기 | 고정 HTTPS 목적지, 좌표·거리·시간·응답 검증 테스트 |
| Google Calendar | 직접 만든 일정 3종 | 계정별 OAuth 후 읽기 전용 일정 조회 | PKCE, 1회 state, 암호화 저장, 만료·갱신·권한 오류·해제 테스트 |
| Hyundai | 직접 만든 차량 상태 | 실차 소유자 OAuth, 차량 목록 및 누적거리 가져오기 | 분리된 계정, 동의 절차, 일회용 확인 코드, 가져오기 재시도와 누적거리 보존 테스트 |

예시 결과에는 `source=mock`, `is_mock=true`가 붙는다. 운영 연결 여부는 배포 후 실제 요청으로 따로 확인한다.

## 설정

기본 `DRIVEMATE_PROVIDER_MODE=mock`. `disconnected`에서는 제공자 호출을 차단한다. `live`에서만 다음 설정을 사용한다.

- `DRIVEMATE_KAKAO_REST_KEY`
- `DRIVEMATE_KAKAO_MOBILITY_KEY` (생략하면 REST 키 사용)
- `DRIVEMATE_GOOGLE_CLIENT_ID`
- `DRIVEMATE_GOOGLE_CLIENT_SECRET`
- `DRIVEMATE_GOOGLE_REDIRECT_URI` — 등록된 HTTPS callback 또는 로컬 개발 loopback HTTP callback
- `DRIVEMATE_TOKEN_ENCRYPTION_KEY` — 무작위 32바이트의 URL-safe Base64

키는 서버 환경으로 주입한다. Google 접근 토큰과 갱신 토큰은 서버에서만 처리한다. Spring 토큰 저장은 AES-256-GCM이며 사용자 ID를 인증 부가 데이터로 결합한다. **기존 Python Fernet 암호문을 자동 이관하지 않는다. 기존 연결은 새 서버에서 다시 동의해야 한다.**

OAuth callback: `/api/v1/integrations/google/callback`. state는 해시로 보관하고 PKCE verifier도 암호화한다. 10분 만료·1회 소비·계정 소유권을 확인하며 연결 해제/새 동의가 진행 중 callback을 무효화한다. 액세스 토큰은 만료 60초 전 갱신한다. Calendar 401은 한 번만 갱신/재시도하며, 403은 갱신 근거로 쓰지 않는다. 연결 해제와 계정 삭제는 로컬 토큰을 지우고 가능한 경우 Google에 폐기를 요청한다.

HTTP는 목적지를 고정하고 리다이렉트를 따르지 않는다. 연결 5초, 응답 전체 10초, 본문 2MB를 제한한다. OAuth 토큰 응답은 추가로 128KB를 제한한다. 제공자 응답 본문·인증 헤더·토큰 포함 URL은 오류 로그에 넣지 않는다.

## Kakao: 서버 키 방식

장소 검색은 `https://dapi.kakao.com/v2/local/search/keyword.json`, 자동차 길찾기는 `https://apis-navi.kakaomobility.com/v1/directions`를 호출한다. 두 API 모두 `Authorization: KakaoAK ...` 헤더로 인증한다. 별도의 사용자 로그인·OAuth callback은 필요하지 않다. 브라우저 지도 SDK의 JavaScript 키는 서버 REST 키와 다른 설정이다. [Local 공식 규격](https://developers.kakao.com/docs/ko/local/dev-guide), [Mobility 공식 규격](https://developers.kakaomobility.com/guide/navi-api/directions)

`GET /api/v1/integrations`의 Kakao 항목은 `auth_type=api_key`, `requires_user_consent=false`다. `configured`는 서버 키의 존재·형식만 확인하며 API 권한 승인을 보증하지 않는다. `connected=false`는 개인 계정 OAuth를 연결하지 않는다는 뜻이다. `capabilities.places`와 `capabilities.routes`의 `live_verified`·`last_verified_at`은 현재 서버 프로세스에서 실제 응답의 검증까지 성공했을 때만 갱신한다. 고정 응답 테스트와 mock 호출은 포함하지 않는다. 해당 기능의 제공자 요청이 실패하면 검증 상태를 지우며, 서버 재시작 시에도 초기화한다. UI는 카카오를 “계정 연결 전”으로 표현하지 않는다.

## Hyundai 실차 소유자 차량 등록

개발 단계에서는 현대 개발자 콘솔에서 본인 명의 Bluelink(CCS) 계약 차량을 활성화한다. 일반 고객 대상 서비스에는 현대의 상용화 승인과 등록 약관이 필요하다. 이 구현은 공식 공개 규격의 계정 호스트 `prd.kr-ccapi.hyundai.com`, 데이터 호스트 `dev.kr-ccapi.hyundai.com`에 연결한다. 상용 승인 후 현대에서 별도 호스트를 지정하면 해당 계약과 배포 설정을 검토한다. [콘솔 가이드](https://developers.hyundai.com/web/v1/hyundai/guide_console), [API 활용 가이드](https://developers.hyundai.com/web/v1/hyundai/guide_api)

1. 서버 환경에 `DRIVEMATE_HYUNDAI_OWNER_ENABLED=true`, `HYUNDAI_CLIENT_ID`, `HYUNDAI_CLIENT_SECRET`, `HYUNDAI_REDIRECT_URI`, `HYUNDAI_TOKEN_ENCRYPTION_KEY`를 설정한다. 현대 전용 암호화 키는 무작위 32바이트의 URL-safe Base64이며 모든 서버 인스턴스에 같은 값을 주입한다. Kakao 키와 관계없이 활성화할 수 있다. 전역 `disconnected` 모드는 외부 요청을 차단한다.
2. 계정 API와 데이터 API의 Redirect URL 두 곳에 동일한 HTTPS 주소 `https://<서비스 호스트>/api/v1/integrations/hyundai/callback`을 등록한다. 사용자는 ‘내 차량 등록’에서 현대 로그인을 시작하고 접근할 차량을 선택한다.
3. DriveMate 서버는 인증 코드를 토큰으로 교환한다. 사용자 브라우저의 임시 페이지에서 ‘현대에서 동의 계속하기’를 누르면 현대가 지정한 HTTPS 주소로 사용자의 단기 접근 토큰과 별도 1회 상태값을 폼 POST한다. 이 경로에서는 현대의 쿠키와 약관 페이지가 같은 브라우저에서 동작한다. 임시 페이지는 캐싱, 스크립트, 프레이밍과 리퍼러 전송을 차단한다. 앱 JSON 응답에는 토큰이 포함되지 않는다. [동의 규격](https://developers.hyundai.com/web/v1/hyundai/specification/data/service_agreement)
4. 현대 동의 후 브라우저에 표시된 8자리 코드를 연결을 시작한 DriveMate 계정에서 입력한다. 그 뒤 해당 계정에서 동의한 차량만 조회하고 선택한 차량의 실측 누적거리를 저장한다. 계정이 다르거나 코드가 만료되거나 다섯 번 틀리면 새로 연결한다. 차량 3대 제한을 적용하고 같은 차량을 다시 가져오면 중복 생성이나 누적거리 감소를 방지한다. 연식과 연료는 추정하지 않는다. [차량 목록 규격](https://developers.hyundai.com/web/v1/hyundai/specification/data/carprofile_carlist)

`schema.sql`의 `hyundai_owner_sessions` 테이블에 계정별 상태 해시, 확인 코드의 HMAC, AES-GCM으로 암호화한 접근 토큰을 보관한다. 접근 가능 시간은 토큰의 잔여 수명과 10분 중 짧은 값이다. 새로운 연결 시 기존 연결을 교체하고 만료 세션을 정리한다. 갱신 토큰을 저장하지 않는다. 차량 조회·가져오기 때마다 이용 자격을 다시 확인한다.

`HyundaiOwnerApiTest`와 `HyundaiOwnerClientTest`는 고정된 제공자 응답으로 코드 재사용, 계정 격리, 동의 순서와 재등록을 검사한다. 실제 고객 계정의 현대 동의 및 상용 호출은 승인된 차량과 고객 본인의 로그인으로 별도 검증해야 한다. 운영 지표 `configured`는 자격 증명 형식을 나타내고 `live_verified`는 실차 확인을 보증하지 않는다.

## 운영 경계

현재 토큰 갱신은 단일 애플리케이션 인스턴스 내 잠금과 DB revision 비교 갱신으로 보호한다. **여러 인스턴스로 수평 확장하기 전에는 DB 기반 갱신 임대/분산 잠금을 구현해야 한다.** 단일 인스턴스 배포를 기준으로 한다. Google consent 앱 검증·테스트 사용자·redirect URI 등록·할당량은 별도 제공자 설정이다.

일정은 90일 이내, offset 포함 시각만 받는다. 종일 일정의 끝 날짜는 exclusive로 유지한다. offset 없는 일정은 해당 경계에 명시된 시간대를 사용하고 DST 중복/누락 시각은 거절한다. 페이지 누락·반복 토큰·서로 다른 내용의 동일 event ID는 부분 성공으로 숨기지 않는다.

## 검사

```bash
./mvnw '-Dtest=ProviderTests,GoogleIntegrationTests' test
```

외부 네트워크를 호출하지 않는 고정 응답 테스트로 구현 계약을 검증한다. 이 테스트 결과는 실계정 연결 성공의 근거가 아니다.
