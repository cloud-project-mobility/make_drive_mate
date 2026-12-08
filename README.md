# DriveMate

DriveMate는 일정에 맞춰 출발 시각을 계산하고, 주행이 끝나면 내 차의 기록을 남기는 웹·Android 앱입니다. 등록한 차량과 조건이 비슷한 온비드 공매 낙찰 사례를 찾아보고, 입력한 유지비와 함께 확인할 수 있습니다.

[웹에서 열기](https://d3p5p0ti3es5d7.cloudfront.net) · [Android 내부 테스트 APK](https://github.com/cloud-project-mobility/make_drive_mate/releases/download/v1.2.0-internal-20261203/drivemate-internal-release.apk) · [APK 설치 안내](docs/ANDROID-APK.md)

## 주요 기능

- **차량 등록** — 차종과 주행거리를 직접 입력하거나 현대 계정을 연결합니다. 허용된 테스트 계정에서는 현대자동차 공식 샘플의 누적 주행거리를 확인할 수 있습니다.
- **출발 계획** — Google 캘린더에서 일정을 고르거나 목적지를 입력하면, 카카오의 예상 운전시간에 주차 후 도보시간과 여유시간을 더해 출발 시각을 계산합니다. 출발 알림도 예약할 수 있습니다.
- **길안내와 주행 기록** — 앱에서 길안내를 시작하고 GPS로 이동 거리를 기록합니다. 주행을 마치고 저장하면 선택한 차량의 기록에 반영됩니다.
- **가격·유지비 상담** — 차종·연료·연식·주행거리가 비슷한 차량의 실제 낙찰가를 조회합니다. 서버가 실제 낙찰가를 집계하고 입력한 월 유지비로 기간별 합계를 계산하면, GPT가 조회 근거를 설명합니다. 차량 관리 질문에는 해당 모델의 제조사 설명서와 원문 쪽수를 제공합니다.

| 현대 공식 샘플로 차량 등록 | Google 일정으로 출발 계획 세우기 |
| --- | --- |
| <img src="docs/evidence/google-onboarding/mobile-google-official-sample-preview.png" width="215" alt="현대 공식 샘플 차량의 누적 주행거리 미리보기"> | <img src="docs/evidence/google-onboarding/mobile-google-calendar-kakao-plan.png" width="215" alt="Google 일정과 카카오 경로를 반영한 출발 계획"> |

## 서비스 구조

Expo·React Native로 웹과 Android 화면을 공유합니다. Spring Boot API는 JDBC로 계정·차량·주행 기록을 PostgreSQL에 저장하고, Python 워커는 낙찰 사례를 SQLite에서 검색하고 제조사 설명서에서 질문에 맞는 원문을 찾습니다. AWS에서는 CloudFront를 통해 웹과 API에 접근하며, API는 ECS Fargate에서 실행하고 서비스 데이터는 RDS PostgreSQL에 저장합니다.

## 로컬 실행

Linux 또는 WSL에서 Node.js 24, npm, JDK 17, Python 3를 준비합니다.

```bash
git clone https://github.com/cloud-project-mobility/make_drive_mate.git
cd make_drive_mate
npm ci
npm run build:backend
npm run export:web
python3 scripts/local-stack.py --web-port 18087
```

[로컬 웹](http://127.0.0.1:18087) · [API 상태](http://127.0.0.1:18085/api/v1/health)

기본 설정은 H2와 외부 API 예시 데이터를 사용합니다. 실제 Google·카카오·현대 연동에는 별도 설정이 필요하고, 공매 검색과 GPT 상담에는 각각 낙찰 데이터와 OpenAI 키가 필요합니다. 실행한 터미널에서 `Ctrl+C`를 누르면 웹과 API가 함께 종료됩니다. [외부 API 설정](backend-spring/PROVIDERS.md)

## 개발 문서

- [차량 설명서 RAG 120문항 평가와 질문별 결과](docs/evidence/2026-12-08/vehicle-rag/README.md)
- [로컬 실행과 테스트](docs/implementations/runtime-verification/README.md) · [CI와 AWS 배포](docs/CICD.md)
- [공매 가격 예측 실험과 실제 낙찰 사례를 사용한 이유](docs/decisions/auction-evidence-20261203.md)
- [단계별 개발 기록](docs/DEVELOPMENT-HISTORY.md) · [문서 목록](docs/README.md)
