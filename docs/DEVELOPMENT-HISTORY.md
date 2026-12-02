# DriveMate 개발 기록

[메인 README](../README.md)에서 사용 흐름과 실행 방법을 볼 수 있습니다. 아래 단계에는 기능을 추가하면서 해결한 문제, 선택한 구현, 그 선택의 장단점, 다시 확인할 수 있는 코드를 모았습니다. 날짜는 저장소의 변경 이력을 기준으로 합니다.

## 1. 온비드 자료에서 차량 가격 비교까지

공매 데이터는 같은 차량이 여러 번 출품되고 연식·가격의 표기가 일정하지 않습니다. 원본의 해시와 수집 시각을 보관하고, 금액 단위와 차명을 정규화한 뒤 시간순으로 훈련·검증·구간 보정·시험 데이터를 나눴습니다. 분할 경계를 가로지르는 차량 그룹을 제거해 이후 기록이 학습에 들어가는 일을 줄였습니다. 물건관리번호로 식별하기 어려운 중복과 사고·옵션 정보의 누락은 남습니다. [수집·정제 코드](../backend/scripts/onbid_data.py) · [파이프라인](../backend/scripts/onbid_pipeline.py) · [온비드 자료 설명](ONBID-DATA.md)

12월 2일 국내 승용차 후보 평가에서는 원자료 14,867행에서 6,835행을 사용했습니다. 중앙값 모델과 트리 앙상블을 같은 기간에 시험해 기준선보다 얼마나 나아졌는지 비교했습니다. Extra Trees 후보의 885건 평균 절대오차는 126.42만원이었습니다. 서비스가 값을 제공하는 823건의 오차만 보면 114.30만원이므로 제공률도 함께 기록합니다. 배포 모델과 로컬 후보의 수치는 각각의 모델 해시와 데이터 분할에 귀속됩니다. [학습 코드](../backend/scripts/onbid_model.py) · [12월 2일 평가 원본](evidence/2026-12-02/local-domestic-ml-metrics.json) · [운영용 모델 호환성 검증](evidence/google-onboarding/model-inference.md)

## 2. Google 로그인·캘린더와 내 차 등록

12월 2일에 Google 로그인으로 계정을 식별하고 사용자가 동의한 캘린더에서 제목·시간·장소를 읽도록 연결했습니다. 신원 확인과 캘린더 읽기 권한을 분리해 사용자가 캘린더 동의를 미뤄도 계정을 사용할 수 있습니다. 공급자 연동에는 리디렉션 주소 등록과 동의가 필요하고, 토큰 만료·권한 철회는 재연결 흐름에서 처리해야 합니다. [온보딩 변경](https://github.com/cloud-project-mobility/make_drive_mate/commit/57dda73) · [로그인 서비스](../backend-spring/src/main/java/com/drivemate/api/providers/GoogleLoginService.java) · [캘린더 구현·검증](implementations/google-calendar/README.md)

차량 등록은 수기 입력과 현대 연동을 제공합니다. 허용된 테스트 계정에서 공식 Sample을 선택하면 서버가 누적거리와 단위를 가져옵니다. 첫 등록의 아반떼 모델명과 연료는 수정할 수 있는 앱 기본값입니다. 소유자 연동에는 현대 측 권한과 사용자 동의가 필요합니다. 일반 계정에 테스트 차량을 자동 등록하지 않습니다. 12월 3일에는 현대 Sample 상태를 읽을 때 캘린더 설정 화면까지 오류로 처리되던 응답 검증을 고쳤습니다. [연동 정책과 수정](https://github.com/cloud-project-mobility/make_drive_mate/commit/7560286) · [Sample 서비스](../backend-spring/src/main/java/com/drivemate/api/HyundaiSampleService.java) · [소유자 연동](../backend-spring/src/main/java/com/drivemate/api/HyundaiOwnerIntegration.java) · [검증 화면](evidence/google-onboarding/README.md)

## 3. 등록 차량과 설명서·사진 연결

12월 3일에 차고에서 선택한 차량의 모델·연식·연료를 설명서 검색 조건에 연결했습니다. 문서 적재 때 임베딩을 한 번 생성하고 등록 때는 카탈로그 ID로 매핑합니다. 검색은 한국어 BM25 순위와 벡터 유사도 순위를 결합합니다. 잘못된 트림의 본문을 인용할 가능성을 줄이지만, 검토 자료가 없는 차종에서는 답변에 쓸 근거가 줄어듭니다. [차량 문서 변경](https://github.com/cloud-project-mobility/make_drive_mate/commit/4819928) · [검색 코드](../backend/scripts/vehicle_rag.py) · [차량·원문·쪽수 매핑](vehicle-manuals.json)

| 자료             | 적재 범위                                                                                                             | 원본과 검증 결과                                                                                                                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 설명서           | 공식 문서 5종, 본문 요약 10개, OpenAI `text-embedding-3-small` 1,536차원                                              | [2016 아반떼 924쪽](https://ownersmanual.hyundai.com/full_pdf/AD/2016/ko_KR#page=924) · [2019 쏘나타 13쪽](https://ownersmanual.hyundai.com/full_pdf/DN8/2019/ko_KR#page=13) · [등록 차량 검색 결과](evidence/registered-vehicles/manual-retrieval.json)        |
| 출시 제원과 사진 | 아반떼 AD·쏘나타 DN8·아이오닉 5·아이오닉 6. CLIP ViT-B/32, 제원 텍스트 8개·사진 4개, 512차원. 검색 주제 벡터 3개 별도 | [생성 코드](../scripts/index-hyundai-launch-specs.py) · [국내 제원, 사진 원본·작성자·라이선스](../assets/vehicles/hyundai-launch-specs.json) · [모델 리비전](https://huggingface.co/Xenova/clip-vit-base-patch32/tree/6b7c523703ae26e39be4b03774966f8571c7f523) |

국내 2016 아반떼 AD 1.6 GDi 제원은 1,591cc이며 대표 사진은 호주 엘란트라 AD Elite입니다. 제원과 사진의 시장·트림을 따로 표시합니다. 차량 등록이 반복돼도 같은 설명서와 벡터를 매번 복제하지 않으므로 카탈로그 교정은 여러 차량에 반영할 수 있습니다. [현대 아반떼 AD 국내 출시 제원](https://www.hyundai.com/kr/ko/brand/heritage/model/avante-history/2015-avante-ad) · [대표 사진 원본과 CC BY-SA 4.0](https://commons.wikimedia.org/wiki/File:2017_Hyundai_Elantra_%28AD%29_Elite_sedan_%282017-12-09%29_01.jpg)

## 4. AI 상담과 백엔드 동시 요청

12월 2~3일에 후속 질문이 이전 분석 조건을 이어받도록 상담을 분리했습니다. 유지비·보유기간별 비교는 계산 코드가 만들고 상담에는 선택 차량과 필요한 기록 요약을 전달합니다. 수식과 근거를 재현할 수 있고 사용자가 입력한 유지비가 결과에 어떻게 반영됐는지 설명할 수 있습니다. 입력하지 않은 정비비용이나 미래 시장 변화까지 증명하지는 못합니다. [상담 변경](https://github.com/cloud-project-mobility/make_drive_mate/commit/3405c20) · [보유비용 계산](../backend/scripts/holding_comparison.py) · [차량별 대화 상태](../src/domain/aiConsultation.ts)

가격 추론·GPT 설명·상담·문서 검색에 독립된 실행 그룹을 두고, 같은 계정의 동일한 진행 요청은 기존 작업의 결과를 기다리게 했습니다. 가격 모델은 상시 워커에 적재했습니다. 프로세스를 반복해서 띄우는 일을 줄이는 대신 태스크마다 모델 메모리가 필요합니다. 그룹의 한도를 넘은 신규 요청에는 HTTP 429가 반환될 수 있습니다. [변경 커밋](https://github.com/cloud-project-mobility/make_drive_mate/commit/5897f86) · [실행 그룹](../backend-spring/src/main/java/com/drivemate/api/AnalysisGroup.java) · [모델 워커](../backend-spring/src/main/java/com/drivemate/api/ResidentPriceWorker.java)

로컬 H2에서 각 시나리오를 8회 실행했습니다. 동일 가격 요청은 성공 건수가 8/32에서 32/32로 늘었고 워커 실행은 8회였습니다. 동일 검색 16건은 워커 실행이 16회에서 8회로 줄었고 성공 응답 p95는 388.30ms에서 443.99ms로 늘었습니다. 혼합 부하 p95는 349.74ms에서 379.83ms였습니다. 고정 250ms 워커로 측정한 값이므로 운영 트래픽이나 실제 GPT 호출 지연에는 별도의 측정이 필요합니다. [실험 입력·원시 로그](evidence/2026-12-03/analysis-groups.json) · [재현 코드](../scripts/benchmark-analysis-groups.py)

## 5. 앱 내 길안내와 실제 주행 기록

12월 2~3일에 주소 자동완성, 현재 GPS를 출발지로 쓰는 길찾기, 지도 안의 도로 경로와 이동 중 갱신을 연결했습니다. 기기에서 위치를 받을 때마다 경로 API를 호출하면 비용과 지연이 늘어납니다. 지도에는 위치를 계속 전달하되 경로 조회는 간격을 두고, 앱이 숨겨지면 화면 조회를 멈춥니다. 화면 마커의 도로 맞춤과 주행거리 계산을 분리해 원래 GPS 관측값으로 기록합니다. 사용자가 주행 종료 후 저장을 선택해야 누적 주행거리에 반영됩니다. [앱 지도 변경](https://github.com/cloud-project-mobility/make_drive_mate/commit/2aaaa25) · [길안내 갱신](../src/services/useGuidanceRoute.ts) · [GPS 거리](../src/domain/gps.ts) · [백그라운드 기록](implementations/background-location/README.md)

재현 실험에는 공개 OSRM 라우터가 OpenStreetMap 도로 위에서 계산한 경로를 사용했습니다. 이 경로의 일부를 합성 GPS 좌표로 재생했습니다. 서울역→시청 원본 경로는 2,702m, 강남역 인근은 393.8m입니다. 각 경로의 끝 8개 지점을 재생해 위치·도착·기록을 확인했습니다. 실제 카카오 조회에서는 같은 요청 좌표에 각각 2,720m와 1,269m가 나왔습니다. 도로 데이터와 공급자가 다른 두 측정을 구분합니다. [서울역→시청 원본 GeoJSON](https://router.project-osrm.org/route/v1/driving/126.9706,37.5547;126.9780,37.5665?overview=full&geometries=geojson) · [강남역 인근 원본 GeoJSON](https://router.project-osrm.org/route/v1/driving/127.0276,37.4979;127.0271,37.5008?overview=full&geometries=geojson) · [OSM 저작자와 이용 조건](https://www.openstreetmap.org/copyright) · [재생 입력](../tests/fixtures/navigation-seoul.json) · [카카오 응답 실측](evidence/registered-vehicles/kakao-directions.json)

## 6. 서울 배포와 일정별 출발 알림

12월 2일에는 서울로 DB와 ECS 서비스를 이전하고 기존 웹 주소를 유지했습니다. GitHub Actions로 코드를 패키징하고 Docker 이미지를 배포합니다. 한 번 검증한 릴리스를 배포·복구할 수 있고, DB 변경은 별도 작업이 필요합니다. 운영 DB에서는 전체 초기화를 끄고 추가형 마이그레이션을 같은 트랜잭션 규칙으로 재검증합니다. [서울 이전 검증](evidence/google-onboarding/seoul-migration.json) · [CI/CD 확인](evidence/google-onboarding/seoul-cicd-complete.json) · [마이그레이션 코드](../infra/aws/migrate_web_push.py)

12월 3일에는 탭이 닫혀도 일정 제목과 **주행** 동작을 전달하도록 Web Push를 추가했습니다. 브라우저 구독과 서버 예약을 계정·기기별로 구분하며, 알림을 눌렀을 때 유효한 로그인에 한해 일회성 클릭 정보로 앱을 다시 엽니다. Linux Firefox 검증에서는 열린 DriveMate 탭이 0개인 상태로 일정 이름을 수신했고, **주행**을 누른 뒤 서울시청이 목적지 입력란에 표시됐습니다. 스마트폰 실기기의 알림 전달에는 별도 확인이 필요합니다. [푸시 변경](https://github.com/cloud-project-mobility/make_drive_mate/commit/df5c3ee) · [서버 예약·전송](../backend-spring/src/main/java/com/drivemate/api/WebDriveReminders.java) · [브라우저 알림·클릭 처리](../public/drive-push.js)

이후 출발 예측에 카카오 미래 운행 정보를 연결했습니다. 계획에 저장한 출발지와 목적지로 분당 트리거에서 해당 시각에 도달한 예약만 재조회합니다. 운전시간에 비례해 30분~3시간 전에 점검하며 교통이 좋아져도 이미 약속한 알림을 늦추지 않습니다. 웹 탭이 닫힌 사이에 사용자가 다른 장소로 이동한 경우에는 앱에서 출발지를 다시 선택해야 합니다. [예정 경로 계산](../backend-spring/src/main/java/com/drivemate/api/providers/KakaoProvider.java) · [트리거 구성](../infra/aws/seoul-traffic-reminders.yaml) · [운영 절차](../infra/aws/TRAFFIC-REMINDERS.md) · [시간대·대체 경로 테스트](../backend-spring/src/test/java/com/drivemate/api/providers/ProviderTests.java) · [알림 앞당김 테스트](../backend-spring/src/test/java/com/drivemate/api/WebDriveRemindersTest.java)

서울 운영 검증에서는 동일한 12시 도착 조건에서 서울역→강남역은 11시 13분, 부산역→서울역은 6시 52분 출발로 계산됐습니다. 별도 시험에서는 운전시간을 의도적으로 1분으로 저장해 교통 재계산이 필요한 상황을 만들었습니다. 기존 알림까지 약 5분이 남은 상태에서 탭을 모두 닫았고, 21초 뒤 앞당겨진 푸시의 **주행**을 눌러 강남역 내비를 열었습니다. 세션 복원과 실제 경로 조회 모두 HTTP 200을 반환했습니다. [입력·응답·검증 범위](evidence/2026-12-03/departure-traffic.json) · [서울 ECS 배포](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/46966606391)

## 이전 릴리스 및 팀 자료

교육용 미국 계정, 이전 CloudFront 배포, 초기 Random Forest 평가와 구버전 APK의 결과는 당시 버전에 해당합니다. 원래 측정값과 로그는 아래 기록에서 확인할 수 있습니다.

- [문서 재구성 전 README 전체](https://github.com/cloud-project-mobility/make_drive_mate/blob/04b6eaa3fa5a55e9298c0b370f25d0960b35694c/README.md) · [11월 인수 기록](FINAL-STATUS.md) · [교육용 배포](ACADEMY-DEPLOYMENT.md)
- [초기 가격 모델](ONBID-MODEL.md) · [학습 후보 비교](ONBID-MODEL-CANDIDATE-v3.md) · [온비드 수집 사이클](CYCLE.md) · [코드 전용 노트북](../notebooks/README.md)
- [Android 버전별 재현 화면](android-ui-verification-2026-12-02.md) · [초기 UI 설계](UX-AUDIT.md) · [발표자료와 데모](PRESENTATION.md) · [FinOps 평가](FINOPS-EVALUATION.md)
