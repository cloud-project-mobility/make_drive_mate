# DriveMate 로컬 실행과 검증

## 실행

저장소 루트에서 JDK 17 이상과 프로젝트의 Node 버전을 사용한다.

```sh
npm ci
npm run build:backend
npm run export:web
python3 scripts/local-stack.py --web-port 18087
```

웹은 `http://127.0.0.1:18087`, Spring은 `http://127.0.0.1:18085/api/v1/health`에서 확인한다. 기본 로컬 DB는 `backend-spring/data/` 아래의 H2이며 제공자는 mock 모드다. 실행한 터미널에서 Ctrl+C로 두 서비스를 종료한다. 통합 브라우저 테스트는 별도 H2를 쓰는 Spring을 18086에 띄우며 웹 포트 18087을 사용하므로 로컬 미리보기를 먼저 종료한다.

```sh
npm run check
(cd backend-spring && ./mvnw -Ddrivemate.verify-routes=true test)
DRIVEMATE_WEB_STATIC=1 npm run test:integrated -- tests/e2e/backend.spec.ts
DRIVEMATE_WEB_STATIC=1 npm run test:integrated -- tests/e2e/google-onboarding.spec.ts tests/e2e/local-preview.spec.ts
(cd backend && uv run ruff check . && uv run ruff format --check . && uv run pytest)
```

## 로그인 복원

기존에는 React 상태에만 로그인 자격을 두었고 푸시 알림을 열었을 때만 별도로 복원했다. 이제 비밀번호와 Google 로그인 모두 원래 세션을 재사용한다. 서버가 세션의 폐기 여부, 만료 시각과 계정 정보를 확인한다. 비밀번호는 발급 시 정한 기한(기본 12시간), 새 Google 로그인은 7일 미사용 또는 최초 로그인 후 30일에 만료한다. [만료 정책과 호환성](../google-calendar/session-retention.md)

- 웹은 로그인 후 `POST /api/v1/auth/session/bind`로 무작위 토큰을 두 부분으로 나누어 보관한다. 앞부분은 복원 경로 전용 HttpOnly·SameSite=Strict 쿠키로, 나머지는 발급 서버 URL과 함께 해당 웹 출처의 저장소에 둔다. HTTPS에서는 Secure 쿠키를 사용하며 로컬 HTTP는 루프백만 허용한다. 전체 bearer와 비밀번호는 Web Storage에 쓰지 않는다.
- iOS와 Android는 Expo SecureStore에 세션 자격과 발급 서버를 보관한다. `POST /api/v1/auth/session/resume`가 성공하고 계정별 차고를 선택한 후 화면을 연다. 연결 실패 시 저장된 자격은 유지하고 다시 온라인이 되거나 앱이 전경에 들어오면 재확인한다.
- 로그아웃과 만료는 저장 자격을 지운다. 비밀번호 변경이나 서버에서 폐기한 자격은 복원 시 401을 받는다. 서버 변경과 계정 교체 중 이전 요청이 끝나도 다른 차고를 열지 않는다.

## 현대 등록 경로

| 로그인 상태 | 현대 계정 연동을 눌렀을 때 |
| --- | --- |
| 허용된 Google 계정으로 로그인 | 공식 개발자 샘플 누적거리를 미리 보고 사용자 입력 차종·이름을 명시적으로 저장한다. |
| 다른 Google 계정 | 소유자 동의를 거쳐 해당 계정 차량을 선택한다. 샘플 차량을 생성하지 않는다. |
| 허용 계정과 연결된 비밀번호 세션 | Google 재로그인을 안내하고 수기 등록을 제공한다. |

예전 수제 아반떼 Mock과 현대 공식 Sample의 출처를 구별한다. 이메일은 서버의 허용 목록에서 판정한다. 테스트는 두 가상 Google 신원과 제공자 응답을 사용한다.

## 조회와 위치 갱신

차량 카탈로그는 페이지와 전체 일치 건수를 한 SQL 문에서 읽는다. WebSocket은 최대 100개 연결 중 재검증 시각이 된 세션을 한 번에 조회한다. 재검증 실패 시 해당 소켓을 종료하고 마지막 좌표를 지운다. 위치 수신 화면과 길안내는 고정 주기로 유효 시간을 검사하는 대신 해당 좌표의 만료 시각에 한 번 타이머를 실행한다. 이동거리 기록에 필요한 GPS 구독과 권한 처리는 기존 경로를 따른다.

PostgreSQL의 임시 세션 100,000개 중 100개가 만료된 상태에서 `EXPLAIN (ANALYZE, BUFFERS)`로 삭제를 확인했다. 실행 계획은 `sessions_expires_at_idx`를 한 번 탐색해 100행을 읽었다. 이 측정은 재현용 분포에 대한 결과다.

## 2026-12-03 로컬 검증

| 범위 | 확인 결과 |
| --- | --- |
| Spring HTTP·WebSocket | 155개 테스트 통과. 선언된 HTTP 메서드·경로 54개 모두 정상 입력에서 2xx를 기록했다. OAuth·외부 제공자의 응답과 일부 worker 응답은 fixture를 사용했다. |
| 웹·클라이언트 | TypeScript 검사, ESLint, 단위 테스트 182개, Expo SDK 의존성 검사 통과. Chromium 데스크톱·모바일의 202개 브라우저 케이스를 검증했다. axe의 22개 화면·스크롤 위치 검사에서 위반이나 콘솔 오류가 없었다. |
| 계정 | 브라우저 새로고침, 새 브라우저 컨텍스트, 서버 세션 폐기 및 이전 차고 복원을 검사했다. Google·현대는 서로 다른 두 로컬 계정으로 확인했다. |
| DB·worker | PostgreSQL 18과 pgvector에서 TLS, 재기동 후 차량 보존, 4개 동시 등록 중 3개 성공, 검색, 합성 모델 0·6·12개월 시뮬레이션을 확인했다. 별도의 로컬 HTTP 요청으로 Python 공매 worker에서 합성 사례 3건을 읽고, 상담 worker에서 외부 모델 호출 없이 정비 기록 질문에 응답했다. |
| Python | worker 테스트 98개, 운영 도구 159개, 기존 FastAPI 테스트 230개와 재시작 검사 통과. 기존 API 분기 포함 커버리지 94%. Ruff 검사와 포맷 검사, 현대 개발자 실험의 오프라인 테스트 149개 통과. |
| 네이티브 | Android API 37 에뮬레이터와 iOS 26.4 시뮬레이터에서 arm64 Release 앱으로 각각 로컬 비밀번호 계정에 로그인했다. 앱을 완전히 종료하고 다시 열어 계정 화면의 이메일을 확인했다. 로그아웃 후 다시 종료·실행했을 때 두 플랫폼 모두 로그인 화면을 표시했다. iOS 시뮬레이터에는 테스트 앱의 Keychain 접근 entitlement를 사용했다. |

## GitHub Actions 검증

스택 중간 변경은 필요할 때 수동 CI로 확인하고, 자동 검증은 `main` 대상 PR과 최종 병합에 집중한다. 연속 병합 때 대기 순서와 커밋 순서가 다를 수 있어 배포 슬롯에서 현재 SHA와 성공한 CI 실행을 함께 확인한다. ECS 갱신 이후에는 안정화·복구와 웹 버전 전환이 끝날 때까지 슬롯을 유지한다. [실행 조건과 산출물 확인](../../CICD.md)

```sh
npm ci
node --test scripts/test-ci-workflow.cjs scripts/test-deploy-workflow.cjs
python3 -m unittest discover -s scripts -p test_ci_scope.py
actionlint
```
