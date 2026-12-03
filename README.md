# DriveMate

등록한 내 차 조건에 맞는 실제 공매 낙찰 사례와 유지비를 살펴보고, 일정에 맞춰 언제 출발할지 계산하는 웹·Android 앱입니다. Google 캘린더에서 일정을 고르거나 목적지를 직접 입력하면 DriveMate 안에서 길안내를 시작할 수 있습니다.

[웹에서 열기](https://d3p5p0ti3es5d7.cloudfront.net) · [Android 내부용 APK 1.2.0](https://github.com/cloud-project-mobility/make_drive_mate/releases/download/v1.2.0-internal-20261203/drivemate-internal-release.apk) · [설치·검증 안내](docs/ANDROID-APK.md) · [단계별 개발 기록과 코드](docs/DEVELOPMENT-HISTORY.md)

## 로그인 유지 수정 · version1

앱 재실행 때 Google 로그인이 풀리던 문제를 보안 저장소·HttpOnly 쿠키와 서버 검증으로 수정하는 브랜치입니다. 7일 미사용/30일 절대 만료, 네트워크 오류 재시도, 로그아웃·계정 전환 경합 처리를 포함합니다. [원인·코드 변경·선택 이유·검증 보고서](docs/implementations/google-calendar/session-retention.md). 운영 반영과 새 APK 발행은 별도 릴리스 단계입니다.

## 차량 분석 변경 · 2026-12-03

차량 분석은 **실제 낙찰 가격 그래프 + GPT 설명**을 사용합니다. 가격 숫자·날짜·유지비 합계는 서버가 원본으로 계산하고, GPT는 확인된 근거를 설명합니다. 실제 운영 반영 여부와 소스 revision은 [배포 실행 기록](https://github.com/cloud-project-mobility/make_drive_mate/actions/workflows/deploy.yml)에서 확인할 수 있습니다.

기존 ML은 동일 신규 32건에서 재학습으로 MAE가 **112.96→79.24만원**, WAPE가 **25.98→18.23%**, 보류율이 **21.88→3.13%**로 개선됐습니다. 하지만 그랜저 하이브리드처럼 개별 조건의 근거 부족이 남아, 이를 내 차 가격 예측으로 제공하지 않기로 했습니다. 모델과 재현 결과는 연구 기록으로 보관합니다.

- [변경 이유·가설·실험·선택·장단점·오버엔지니어링 검토](docs/decisions/auction-evidence-20261203.md)
- [동일 시험 자료 비교 그래프](docs/evidence/auction-evidence-20261203/model-comparison.png) · [결과와 원본 대조 집계](docs/evidence/auction-evidence-20261203/results.json)
- 2010~2026-12-02의 정제 낙찰 **31,039건**을 확보했습니다. 원본 대조와 200개 검색 조건의 검사 결과를 보고서에 분리해 기록합니다. 이것을 내 차 가격 예측 정확도라고 표현하지 않습니다.
- [실제 GPT 응답 6건 검증](docs/evidence/auction-evidence-20261203/live-gpt.json): 사례 없음, 근거 없는 가격 확정, 미래가격 보장, 데이터 조작 요청, 유지비 중복 계산을 확인했습니다. 6건 통과를 전체 환각률 0%나 가격 예측 정확도로 주장하지 않습니다.

## 앱에서 해볼 수 있는 일

| 하고 싶은 일       | 앱에서 이동할 곳                                        | 확인할 수 있는 결과                                                                                                                                                         |
| ------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 내 차 등록         | Google로 시작 → 내 차 → 차량 등록                       | 수기 입력 또는 계정에 허용된 현대 연동으로 등록합니다. 공식 Sample의 누적거리를 km로 환산하고 모델·연료 예시를 수정할 수 있습니다. 삭제 시 차량과 연결된 기록을 확인합니다. |
| 가격과 유지비 비교 | 홈 → AI 상담 → 차량 조건 확인                           | 실제 낙찰 가격 그래프와 입력 유지비 합계를 보고 GPT에게 설명을 받습니다. 조회된 사례는 내 차 예상 매도가나 미래 시세가 아닙니다.                                            |
| 내 차 설명서 확인  | 내 차 → 차량 문서                                       | 모델·연식·연료에 맞는 제조사 설명서와 원문 쪽수, 대표 사진의 출처를 확인합니다.                                                                                             |
| 언제 출발할지 결정 | 이동 계획 → 주간 이동 계획표 → 이 일정의 출발 시간 계산 | 도착 시각과 목적지를 가져옵니다. 현재 GPS 또는 지정한 출발지에서 도로 거리·예상 운전시간을 구하고 도보·여유 시간을 반영합니다.                                              |
| 바로 길찾기        | 홈 → 길찾기 → 목적지 입력                               | 계획 없이 앱 안에서 경로를 봅니다. 주행을 마치고 저장하면 선택한 차량의 주행 기록에 반영됩니다.                                                                             |

| 현대 Sample 등록 미리보기                                                                                                                                         | Google 일정에서 출발 계획 만들기                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/evidence/google-onboarding/mobile-google-official-sample-preview.png" width="215" alt="모바일 화면에서 현대 공식 Sample 누적거리를 확인하는 모습"> | <img src="docs/evidence/google-onboarding/mobile-google-calendar-kakao-plan.png" width="215" alt="Google 일정의 장소와 카카오 경로를 적용한 이동 계획"> |

## 출발 시각과 알림

**권장 출발 = 일정 도착 시각 − 예상 운전시간 − 주차 후 도보시간 − 여유시간**입니다. 예를 들어 12시 도착, 운전 19분, 도보 10분, 여유 10분이면 11시 21분 출발이고 기본 출발 알림은 11시 11분입니다. 앱은 예정 출발 시간대의 교통 예측, 조회 시점 교통, 직접 입력한 시간을 각각 표시합니다. GPS로 측정한 실제 운전시간은 주행을 마친 뒤 기록에서 확인합니다.

**서울 운영 API 조회 예시.** 2026년 12월 5일 낮 12시 도착, 도보 10분, 여유 10분을 똑같이 입력했습니다. 서울역→강남역은 10.7km·운전 약 27분으로 11시 13분 출발, 부산역→서울역은 404.2km·약 4시간 48분으로 6시 52분 출발이었습니다. 12월 3일 조회한 예정 시간대 예측이며, 출발 전 재조회에서 달라질 수 있습니다. [실험 조건과 조회 결과](docs/evidence/2026-12-03/departure-traffic.json)

| 예약한 알림              | 기준 시각과 동작                                                                                                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google 일정 알림         | 시작 시각과 장소가 있는 일정에서 신청하면 일정 시작 10분 전에 제목과 목적지를 알립니다. **주행**을 누르면 앱 내비에 목적지가 채워집니다. 동명의 장소가 여러 곳이면 직접 선택합니다.                |
| 경로가 있는 웹 출발 알림 | 출발 30분~3시간 전에 저장한 두 좌표의 도로 교통을 한 번 다시 조회합니다. 점검 시점은 예상 운전시간에 비례합니다. 정체로 출발이 빨라지면 알림도 앞당기고, 재조회에 실패하면 기존 시각을 유지합니다. |
| 모바일 기기 알림         | 저장할 때 계산한 권장 출발 10분 전에 운영체제가 알립니다. 실제 전달 시각은 권한, 연결 상태, 운영체제 설정에 따라 달라집니다.                                                                       |

웹 푸시를 허용하면 DriveMate 탭을 닫아도 받을 수 있습니다. 탭이 닫힌 동안 서버는 예약할 때 저장한 출발지를 사용합니다. iPhone에서는 홈 화면에 추가한 웹 앱에서 알림을 허용해야 합니다. [알림 트리거 운영 문서](infra/aws/TRAFFIC-REMINDERS.md) · [카카오 미래 운행 정보](https://developers.kakaomobility.com/guide/navi-api/future) · [iOS 웹 푸시](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

## 구조와 기술 선택

```mermaid
flowchart LR
    App["Expo 웹 · Android"] --> Edge["CloudFront"]
    Edge --> Api["서울 ECS Fargate · Spring API"]
    Api --> Db["RDS PostgreSQL"]
    Api --> Providers["Google · Kakao · 현대"]
    Api --> Worker["Python 낙찰 검색 · 문서 검색 · AI 상담"]
    Worker --> Sources["실제 낙찰 DB · 문서 인덱스 · OpenAI"]
    Timer["EventBridge Scheduler"] --> Lambda["Lambda · 1분마다 트리거"]
    Lambda --> Edge
    Api --> Push["브라우저 푸시 서비스"]
    Push --> App
```

| 기술                                      | 선택 이유와 장점                                                                                                      | 비용·제약                                                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Expo · React Native · TypeScript          | 차량 등록·계획·가격 계산을 웹과 Android가 공유합니다. GPS와 알림은 플랫폼별 서비스로 분리합니다.                      | 백그라운드 주행과 모바일 알림은 별도 권한과 기기 검증이 필요합니다.                               |
| Spring Boot · JDBC · PostgreSQL           | 계정·차량 소유권과 알림 예약을 서버에서 확인하고 트랜잭션으로 중복을 제어합니다.                                      | H2 테스트만으로 운영 스키마를 검증하기 어려워 RDS용 마이그레이션을 따로 실행합니다.               |
| 카카오 경로 API · 기기 GPS                | 도로 거리·교통 예측으로 출발을 계산하고 실제 GPS로 현재 위치와 주행거리를 표시합니다.                                 | 장소명이 모호하면 선택이 필요합니다. 조회 한도, 교통 변화, 위치 권한이 결과에 영향을 줍니다.      |
| SQLite · RAG · GPT                        | 정형 낙찰 조건은 SQL로 검색하고 실제 숫자는 서버가 집계합니다. GPT가 근거를 설명합니다.                               | 실제 사례가 부족하면 가격 그래프를 채우지 않습니다. GPT 해석은 추가 검토가 필요합니다.            |
| Docker · ECS Fargate · GitHub Actions     | 웹과 API의 같은 릴리스 산출물을 검증해 서울에 배포합니다. 새 상담은 상주 가격 모델 없이 실제 낙찰 자료를 조회합니다.  | 상시 태스크 비용이 들고, 진행 중인 동일 요청의 병합 범위는 태스크 한 대입니다.                    |
| EventBridge Scheduler · Lambda · Web Push | 개인별 타이머를 브라우저에 두지 않고 서버에서 여러 예약을 처리합니다. Lambda에는 일정·GPS 데이터가 전달되지 않습니다. | 유휴 시간에도 분당 트리거가 발생합니다. 푸시 전달에는 브라우저 구독과 네트워크 연결이 필요합니다. |

## 검증 결과

| 검증한 질문                                  | 관측 결과                                                                                                                                                           | 코드·근거                                                                                                                                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 이전 ML 실험의 공매 추정 오차는?             | 국내 승용차 후보 모델의 시간순 시험 885건에서 평균 절대오차 126.42만원, 중앙값 기준 모델 147.63만원. 가격을 제공한 823건의 오차는 114.30만원입니다.                 | [평가 지표](docs/evidence/2026-12-02/local-domestic-ml-metrics.json) · [모델 실행 환경 검증](docs/evidence/google-onboarding/model-inference.md)                                                  |
| 등록한 차와 다른 연료의 설명서를 제외하는가? | 공식 설명서 5종의 검토 요약 10개를 1,536차원으로 임베딩했습니다. 2016 아반떼 가솔린 오일 질문은 PDF 924쪽을 인용하고, 경유 조건에서는 가솔린 근거가 0건이었습니다.  | [검색 로그](docs/evidence/registered-vehicles/manual-retrieval.json) · [상담 응답](docs/evidence/registered-vehicles/assistant-answer.json)                                                       |
| 같은 요청이 몰려도 처리할 수 있는가?         | 동일 가격 요청 성공이 8/32→32/32건, 동일 문서 검색의 워커 실행이 16→8회였습니다. 검색 p95는 388.30→443.99ms로 늘었습니다. 로컬 H2와 250ms 고정 워커로 측정했습니다. | [전후 측정 원본](docs/evidence/2026-12-03/analysis-groups.json) · [재현 스크립트](scripts/benchmark-analysis-groups.py)                                                                           |
| 길안내와 기록에 GPS가 어떻게 쓰이는가?       | 서울역→시청과 강남역 인근의 도로 좌표를 각 8개씩 브라우저에 재생해 지도 갱신과 도착을 확인했습니다. Android 백그라운드 기록은 별도 에뮬레이터에서 검증했습니다.     | [재생 좌표](tests/fixtures/navigation-seoul.json) · [카카오 실측](docs/evidence/registered-vehicles/kakao-directions.json) · [Android 검증](docs/evidence/google-onboarding/native-emulator.json) |

새 화면의 공매 수치는 온비드 실제 낙찰가입니다. 과거 ML 문서의 6·12개월 값은 당시 시장 조건을 고정한 실험 시나리오로, 새 차량 분석에서는 표시하지 않습니다. 대표 사진은 같은 세대의 해외 사양일 수 있어 국내 제원과 사진의 시장·연식·출처를 따로 보관합니다. [가격 모델 평가](docs/VEHICLE-RAG-ML-CHECK.md) · [사진·제원 출처와 라이선스](assets/vehicles/hyundai-launch-specs.json)

## 로컬 실행

Linux 또는 WSL에서 Node.js 24, npm, JDK 17을 사용합니다. 처음 실행하면 Maven 래퍼가 의존성을 내려받습니다.

```bash
git clone https://github.com/cloud-project-mobility/make_drive_mate.git
cd make_drive_mate
npm ci
npm run build:backend
npm run backend
```

다른 터미널에서 같은 폴더를 열고 웹을 실행합니다.

```bash
npm run web -- --localhost --port 8081
```

[로컬 웹](http://127.0.0.1:8081)과 [API 상태](http://127.0.0.1:18085/api/v1/health)를 확인합니다. 기본 백엔드는 H2와 외부 연동 예시 모드를 사용합니다. 실연동에는 서버 자격 증명이 필요하고, 웹 지도에는 JavaScript 키와 카카오 허용 도메인이 필요합니다. 공개 저장소에는 학습 원본과 비공개 모델 가중치를 포함하지 않습니다. [외부 서비스 설정](backend-spring/PROVIDERS.md) · [모델·검색 실행 조건](docs/TEAM-HANDOFF.md)

## 테스트와 배포

```bash
npm run check
npm run check:backend
npm run build:backend
npx playwright install chromium
npm run export:web
DRIVEMATE_WEB_STATIC=1 npm run test:integrated -- tests/e2e/google-onboarding.spec.ts
```

GitHub Actions가 Spring·Python·웹 통합 검사를 통과한 main의 릴리스로 ECS를 갱신합니다. RDS 스키마 변경은 서비스 교체와 독립적으로 적용하고 두 번 실행해 멱등성을 확인합니다. Android 내부 배포용 APK는 별도 워크플로에서 서명·패키지·ABI·내장 API 주소를 검사합니다. [CI](.github/workflows/ci.yml) · [서울 CD](.github/workflows/deploy.yml) · [DB 마이그레이션](infra/aws/SCHEMA-MIGRATIONS.md) · [APK 빌드](.github/workflows/android-apk.yml)

[단계별 변경·설계 판단·실험 원본](docs/DEVELOPMENT-HISTORY.md) · [차량 문서 및 사진 매핑](docs/vehicle-manuals.json) · [요구사항 대응표](docs/REQUIREMENTS-TRACEABILITY.md) · [팀 인수 문서](docs/TEAM-HANDOFF.md)
