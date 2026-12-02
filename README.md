# DriveMate

## 등록한 차량의 문서와 AI 상담

차량을 현대 연동 또는 수기로 등록하고 **내 차 → 차량 문서**를 열면 선택한 차량의 취급설명서, 확인한 본문 쪽, 대표 사진과 제원이 나타납니다. AI 상담은 등록한 제조사·모델·연식·연료로 설명서 후보를 먼저 좁힙니다. 차고에서 차량을 바꾸면 문서와 상담 대상도 바뀝니다. [DriveMate 웹](https://d3p5p0ti3es5d7.cloudfront.net) · [차량 문서 화면](src/app/vehicle-documents.tsx) · [차량별 매핑](docs/vehicle-manuals.json)

| 국내 내연기관 사양 | 제원 | 공식 문서 | 대표 사진 |
| --- | --- | --- | --- |
| 2016 아반떼 AD 1.6 GDi 가솔린 | 1,591 cc · 132 PS · 전장 4,570 mm | [2016 취급설명서](https://ownersmanual.hyundai.com/full_pdf/AD/2016/ko_KR) · [2015년 9월 출시 대표 제원](https://www.hyundai.com/kr/ko/brand/heritage/model/avante-history/2015-avante-ad) | [EurovisionNim · 호주 2017 엘란트라 AD Elite · CC BY-SA 4.0](https://commons.wikimedia.org/wiki/File:2017_Hyundai_Elantra_%28AD%29_Elite_sedan_%282017-12-09%29_01.jpg) |
| 2019 쏘나타 DN8 스마트스트림 가솔린 2.0 | 1,999 cc · 160 PS · 전장 4,900 mm | [2019 취급설명서](https://ownersmanual.hyundai.com/full_pdf/DN8/2019/ko_KR) · [현대 국내 출시 제원](https://www.hyundai.com/kr/ko/brand/brandstory/heritage/2019-sonata-dn8) | [Kevauto · 미국 뉴욕 오토쇼 전시차, 2019년 촬영 · CC BY-SA 4.0](https://commons.wikimedia.org/wiki/File:2019_Hyundai_Sonata_%28DN8%29_front_in_bright_red%2C_NYIAS_2019.jpg) |

아반떼는 국내 출시표의 대표 엔진 사양과 2016년 취급설명서의 차체 제원을 연결했습니다. 쏘나타의 뉴욕 전시 사진은 같은 세대 외관 참고용이며 앱에서 축소본으로 표시합니다. 전기차 제원에는 [2021 아이오닉 5 국내 자료](https://www.hyundai.com/kr/ko/brand/brandstory/heritage/2021-ioniq5)와 [crash71100의 CC0 사진](https://commons.wikimedia.org/wiki/File:Hyundai_Ioniq_5_%28front%29.jpg), [2022 아이오닉 6 국내 자료](https://www.hyundai.com/kr/ko/brand/brandstory/heritage/2022-ioniq6)와 [Calreyn88의 영국 2023년 CC0 사진](https://commons.wikimedia.org/wiki/File:2023_Hyundai_ioniq_6.jpg)을 사용했습니다. 아이오닉 6은 공식 페이지의 출시 제목인 2022년 9월을 따랐습니다.

| 인덱스 | 자료와 벡터 | 검증 |
| --- | --- | --- |
| 차량 설명서 RAG | 공식 문서 5종의 검토된 본문 요약 10개 · `text-embedding-3-small` · 1,536차원 | 실제 임베딩 질의에서 아반떼 AD 가솔린의 오일량 질문은 [PDF 924쪽](https://ownersmanual.hyundai.com/full_pdf/AD/2016/ko_KR#page=924), 쏘나타 DN8의 전장·축거 질문은 [PDF 13쪽](https://ownersmanual.hyundai.com/full_pdf/DN8/2019/ko_KR#page=13)을 반환했습니다. 2016 아반떼 경유로 바꾸면 가솔린 근거는 0건입니다. [검색 로그](docs/evidence/registered-vehicles/manual-retrieval.json) · [GPT 상담의 924쪽 인용 결과](docs/evidence/registered-vehicles/assistant-answer.json) |
| 대표 제원·사진 | 4개 차종·연식 · 제원 텍스트 8개와 사진 4개 · CLIP ViT-B/32, 512차원 · 검색 주제 벡터 3개 별도 | 2회 생성한 인덱스 SHA-256 `5bf5670deaa5c54d88e22fe5c966615f61f5678e45ef70dc7060010278b5b2b0`. DB에 카탈로그 ID별로 적재하고 내용이 바뀐 행만 갱신합니다. [모델 리비전](https://huggingface.co/Xenova/clip-vit-base-patch32/tree/6b7c523703ae26e39be4b03774966f8571c7f523) · [제원·사진 출처 및 해시](assets/vehicles/hyundai-launch-specs.json) |

운영 컨테이너는 설정된 pgvector 컬렉션을 우선 사용합니다. 해당 설정이 비어 있으면 릴리스와 함께 검증한 공개 설명서 인덱스를 사용합니다. 두 경로 모두 적용 차종을 확인한 뒤 BM25와 코사인 순위를 결합합니다. 임베딩은 문서 적재 시 만들며, 차량 한 대를 추가할 때마다 같은 설명서를 다시 임베딩하지 않습니다. [차량 RAG](backend/scripts/vehicle_rag.py) · [컨테이너 설정](infra/containers/runtime.py) · [제원 생성 코드](scripts/index-hyundai-launch-specs.py) · [서울 DB 스키마 적용](infra/aws/SCHEMA-MIGRATIONS.md)

## 캘린더·길안내 GPS 실험

**이동 계획 → 주간 이동 계획표 → 일정 장소로 길안내**에서 Google 일정의 장소가 도착지에 채워집니다. **홈 → 길찾기**에서는 목적지를 직접 입력합니다. 두 경로 모두 현재 위치를 출발지로 받아 카카오 검색 후보에서 고른 도로 경로를 표시합니다. 주행을 마친 뒤 **기록 저장**을 선택하면 내 차 주행 기록에 반영됩니다. 캘린더를 읽는 동작이나 즉시 길안내는 이동 계획을 생성하지 않습니다. [Google Calendar Events](https://developers.google.com/workspace/calendar/api/v3/reference/events/list) · [카카오 자동차 길찾기](https://developers.kakaomobility.com/docs/navi-api/directions/)

| 재현 입력 | 원본 도로 데이터 | 검증 범위 |
| --- | --- | --- |
| Google 일정의 서울시청 장소 | [서울역→서울시청 OSRM GeoJSON](https://router.project-osrm.org/route/v1/driving/126.9706,37.5547;126.9780,37.5665?overview=full&geometries=geojson) · 응답 2,702 m, 114점 | 마지막 8개 도로 좌표로 지도 위치, 도착 상태와 주행 기록을 확인 |
| 직접 입력한 강남역 인근 목적지 | [강남역 인근 OSRM GeoJSON](https://router.project-osrm.org/route/v1/driving/127.0276,37.4979;127.0271,37.5008?overview=full&geometries=geojson) · 응답 393.8 m, 17점 | 마지막 8개 도로 좌표로 캘린더 호출 없이 같은 동작을 확인 |

데스크톱·모바일 Chromium에서 차량 문서, 캘린더 출발, 직접 길안내, 저장·폐기 검증 8건이 통과했습니다. 각 재생에서 지도 프레임이 좌표 8개를 받았고, 도착까지 경로 API는 1회 호출됐습니다. 두 실험은 고정한 도로 좌표를 브라우저 GPS 입력으로 재생합니다. 원본 도로 데이터는 © OpenStreetMap contributors이며 실험 응답의 도로 끝점은 요청한 건물 핀과 다를 수 있습니다. 운영에서는 기기가 전송한 좌표를 사용합니다. 지도 마커는 경로에서 20 m 이내일 때 가까운 도로 지점에 표시하고, 주행거리 계산에는 원래 GPS 관측값을 사용합니다. [원본 데이터 이용 조건](https://www.openstreetmap.org/copyright) · [재생 좌표](tests/fixtures/navigation-seoul.json) · [브라우저 검증 코드](tests/e2e/google-onboarding.spec.ts) · [GPS 거리 처리](src/domain/gps.ts) · [지도 위치 맞춤](src/domain/navigation.ts)

같은 출발·도착 좌표로 운영 연동 키를 사용해 카카오모빌리티에도 직접 요청했습니다. 서울역→서울시청은 2,720 m·도로 구간 9개, 강남역 인근은 1,269 m·7개를 받았습니다. 위 GPS 재생은 재현 가능한 OpenStreetMap 도로 표본을 사용하므로 두 제공자의 경로 길이는 다를 수 있습니다. [카카오 요청 URL과 실측 로그](docs/evidence/registered-vehicles/kakao-directions.json)

재현 명령은 저장소 루트에서 실행합니다.

```sh
npm run check
npm run test:e2e -- tests/e2e/google-onboarding.spec.ts -g 'registered vehicle|GPS stream'
python3 -m unittest discover -s backend/scripts -p test_vehicle_rag.py
python3 backend/scripts/vehicle_rag.py preview --manuals docs/vehicle-manuals.json --make 현대 --model 아반떼 --year 2016 --fuel 휘발유 --question '가솔린 엔진 오일량은 어떻게 점검하나요?'
```

## 12월 3일 길안내와 주행 기록

홈의 **주행 시작**, 이동 계획의 **출발하기**, 출발 알림의 **주행**은 DriveMate 내비를 엽니다. 다음 이동 계획에 출발·도착 좌표가 있으면 바로 안내를 시작합니다. 목적지가 없으면 현재 위치 지도에서 목적지를 선택합니다.

저장한 이동 계획은 권장 출발 10분 전, 시간과 장소가 있는 Google 일정은 주간 이동 계획표에서 신청한 일정 시작 10분 전에 알립니다. 알림에는 일정 이름이 표시됩니다. Android·iOS는 기기 권한을 허용하면 앱이 닫혀 있어도 운영체제가 예약 알림을 전달합니다. 웹에서 알림을 허용하면 탭을 닫아도 브라우저의 푸시 서비스가 일정 알림을 전달합니다. iPhone·iPad는 홈 화면에 추가한 웹 앱에서 허용해야 합니다. 미지원 환경이나 권한 거절 시에는 열려 있는 탭에서만 알립니다. 알림에서 **주행**을 누르면 해당 목적지를 엽니다. Google 장소에 검색 후보가 여러 개면 하나를 선택합니다.

홈에서 **길찾기**를 누르면 DriveMate 지도와 목적지 검색이 열립니다. 출발지는 현재 기기 위치로 채워집니다. 목적지를 고르면 지도에 도로 경로와 예상 거리·시간이 표시됩니다. **이 경로로 안내 시작**을 누르면 현재 위치를 따라가고, 등록한 차량의 주행 기록을 시작합니다. 출발지를 직접 지정할 수도 있습니다. 등록한 차량으로 주행한 뒤 **저장**을 선택하면 주행 기록과 누적거리에 반영합니다. 버리기를 선택하면 기록을 남기지 않습니다. **이동 계획**의 주간 계획표는 Google 캘린더의 읽기 권한으로 해당 주 일정을 조회하고 직접 만든 계획도 날짜별로 표시합니다. 바로 길안내를 시작하거나 마쳐도 일정을 생성하지 않습니다.

홈과 길안내 화면의 **긴급 도움**에서는 교통사고·의도치 않은 가속 대처 안내, 119·112 전화 연결, 현재 좌표와 측정 시각을 확인할 수 있습니다. 위치를 확인할 수 없을 때도 안내를 볼 수 있습니다. 위치 공유는 직접 선택하며 차량 설명서 검색에 좌표를 보내지 않습니다. [DriveMate 웹](https://d3p5p0ti3es5d7.cloudfront.net) · [긴급 도움](https://d3p5p0ti3es5d7.cloudfront.net/emergency)

## DriveMate 백엔드 성능 측정

같은 계정이 동일한 분석을 동시에 요청하면 진행 중인 결과를 공유합니다. 가격 추론, GPT 가격 설명, AI 상담, 문서 검색은 각각 독립된 실행 그룹을 사용합니다. 그룹당 응답을 기다리는 HTTP 요청은 최대 4개이며, 처리 용량을 넘으면 429를 반환합니다. 오프라인 가격 워커는 서버 시작 시 모델을 검증하고 메모리에 올립니다. 유료 작업에는 기존 DB 기반 동시 실행 한도 2건과 예산을 적용합니다. 중복 처리는 각 ECS 태스크 내부에서 실행 중인 요청에만 적용하며, 완료 결과와 대화는 저장하지 않습니다.

| 동시 요청 시나리오 | 성공 건수 변경 전 → 후 | 워커 실행 전 → 후 | 성공 응답 p50 전 → 후 | 성공 응답 p95 전 → 후 |
| --- | ---: | ---: | ---: | ---: |
| 같은 가격 분석 4건 × 8회 | 8/32 → 32/32 | 8 → 8 | 264.48 → 274.98 ms | 381.77 → 369.38 ms |
| 같은 문서 검색 2건 × 8회 | 16/16 → 16/16 | 16 → 8 | 330.16 → 349.57 ms | 388.30 → 443.99 ms |
| 가격·상담·검색 각 1건 × 8회 | 24/24 → 24/24 | 24 → 24 | 327.37 → 336.15 ms | 349.74 → 379.83 ms |
| Google 세션 프로필 순차 조회 120회 | 120/120 → 120/120 | DB 직접 조회 | 6.62 → 6.04 ms | 15.65 → 19.59 ms |

가격 중복 요청에서 발생하던 429 응답 24건이 사라졌고, 문서 검색은 같은 응답 수에 필요한 워커 실행이 절반으로 줄었습니다. 세 그룹이 실제로 겹쳐 실행된 횟수는 전후 모두 8/8회입니다. 검색·혼합·프로필의 p95는 이번 측정에서 증가했습니다. Google 세션과 프로필을 읽는 SQL은 한 번의 조인으로 합쳤고, 기존 시간창에서 허용되는 요청은 조건부 UPDATE 한 번으로 사용량을 갱신합니다.

2026년 12월 3일 KST에 변경 전 커밋 `9bc815b`과 변경 후 Spring JAR를 같은 WSL 환경에서 비교했습니다. HTTP·인증·요청 한도·예산·프로세스 실행은 실제 코드, DB는 격리된 H2, 모델·OpenAI·검색 응답은 250ms 고정 작업으로 대체했습니다. 수치는 로컬 작업 처리 및 성공 응답 시간입니다. 운영 RDS와 외부 API 지연, 실제 모델의 추론시간은 이 실험의 측정 대상에서 제외했습니다. ECS 로그의 `analysis group`, `joined`, `duration_ms`, `outcome`으로 작업별 소요시간과 합쳐진 요청 수를 확인할 수 있습니다. [측정 로그와 JAR 해시](docs/evidence/2026-12-03/analysis-groups.json) · [벤치마크 코드](scripts/benchmark-analysis-groups.py)

재현하려면 두 리비전에서 각각 `sh backend-spring/mvnw -f pom.xml -DskipTests package`로 JAR를 빌드하고 아래 명령에 경로를 지정합니다. Python 3.11 이상과 Java 17 이상이 필요합니다.

```sh
python3 scripts/benchmark-analysis-groups.py --before /tmp/drivemate-before.jar \
  --after backend-spring/target/drivemate-api-0.2.0.jar --rounds 8 --output /tmp/drivemate-analysis.json
```

[12월 1일 Android UI 및 ECS API 호환성 변경·검증 기록](docs/android-2026-12-01.md)

## Android 1.0.5에서 내 차량 등록하기

로그인 후 **내 차 등록**에서 **현대 차량 불러오기** 또는 **수기로 차량 등록**을 선택합니다. 배포용 앱은 AWS의 DriveMate 서버에 자동으로 연결합니다.

| 계정과 등록 방법 | 앱에서 하는 일 | 검증 결과 |
| --- | --- | --- |
| 지정한 테스트 계정 · 현대 차량 불러오기 | 체험할 구동 방식을 선택하고 **샘플 차량 가져와 등록**을 누릅니다. | 로컬 Spring에 연결한 모바일 웹에서 현대 공식 Sample Test의 **120,144.7km**를 가져왔습니다. 두 번 등록한 뒤 계정과 기기에서 같은 차량 한 대를 확인했습니다. |
| 일반 계정 · 현대 차량 불러오기 | 현대 계정에 로그인하고 정보 제공에 동의한 뒤, 브라우저에 표시된 8자리 코드를 앱에 입력하고 본인의 차량을 선택합니다. | 제공자 응답을 모의한 모바일·데스크톱 UI에서 잘못된 코드, 재입력, 차량 선택과 등록을 확인했습니다. 실제 차주의 차량 등록은 운영 검수와 본인 동의 후 확인해야 합니다. |
| 수기로 차량 등록 | 차량 이름, 모델과 누적거리를 입력하고 저장합니다. | 운영 서버에 연결한 APK에서 **48,250km**를 입력했습니다. 앱 차고에 차량이 나타났고 계정에서 다시 조회해 같은 거리의 차량 한 대를 확인했습니다. |

| 등록 방법 선택 · 운영 APK | 샘플 가져오기 · 로컬 모바일 웹 | 등록한 차량 · 로컬 모바일 웹 |
|:---:|:---:|:---:|
| [<img src="docs/evidence/android-1.0.5/registration-apk.png" alt="현대 차량 불러오기와 수기 등록이 있는 Android 화면" width="210">](docs/evidence/android-1.0.5/registration-apk.png) | [<img src="docs/evidence/android-1.0.5/sample-registration-web.png" alt="현대 샘플 가져오기와 구동 방식 선택" width="210">](docs/evidence/android-1.0.5/sample-registration-web.png) | [<img src="docs/evidence/android-1.0.5/sample-garage-web.png" alt="내 차 한 대와 누적거리 120,144.7km" width="210">](docs/evidence/android-1.0.5/sample-garage-web.png) |

**APK 업데이트 검증.** 에뮬레이터의 1.0.4에 로컬 서버 주소를 저장하고 같은 서명의 1.0.5를 덮어 설치했습니다. 주소를 다시 입력하지 않고 운영 계정으로 로그인했습니다. 운영 서버는 현대 등록 방법을 조회하는 새 경로를 아직 지원하지 않아 앱에 수기 등록 안내가 표시됐습니다. [샘플 차량 편집 화면의 누적거리](docs/evidence/android-1.0.5/sample-mileage-web.png)

기존 운영 서버에서는 현대 Sample 경로가 HTTP 405를 반환했습니다. 새 Spring 배포 시 관리자가 테스트용 DriveMate 계정 ID와 현대 설정을 지정해야 합니다. GitHub에서 `main` CI가 성공하면 배포 역할이 연결된 저장소에서는 기존 ECS 배포 워크플로가 동작합니다. [테스트 계정 지정과 AWS 배포 절차](docs/hyundai-sample-deployment.md)

## 12월 2일 차량 상담과 가격 분석 검증

운영 서버에 연결한 APK 1.0.4에서는 추천 질문에 답변이 표시됐습니다. 제조사 문서 검색과 새 가격 모델은 로컬에서 검증했습니다. 아래 오차는 온비드 공매 낙찰가 기준입니다.

| 사용자가 겪는 증상 | 확인한 원인 | 수정 내용과 검증 결과 |
| --- | --- | --- |
| 추천 질문 ‘지금 팔아도 괜찮을까요?’를 보내면 입력 오류가 뜸 | 운영 서버가 새 앱이 보낸 차량 식별 필드를 HTTP 422로 거절했습니다. | APK 1.0.4는 해당 입력 오류일 때 호환되는 형식으로 다시 요청합니다. 운영에서 차량 미등록 계정과 2023년식 아반떼 계정 모두 답변을 받았습니다. 두 답변에는 차량 문서 인용이 없었습니다. |
| 차량에 연료를 등록했는데 설명서 검색에 필요한 정보가 빠짐 | 앱이 연료를 가격 분석 입력에서만 가져왔습니다. 기존 자료 목록은 Git에서 빠지는 로컬 색인 파일을 가리켰습니다. | 저장한 연료도 검색에 쓰도록 수정하고, 아반떼·K5 하이브리드·아이오닉 5 설명서에서 차종·연식·연료와 원문 위치를 담은 요약 6개를 추가했습니다. 키 없는 검색에서 질문 6개 모두 의도한 절이 1위였고 범위가 다른 차량 3건은 제외됐습니다. |
| 중고차 시세를 물었는데 정비 문서가 검색 후보에 잡힘 | ‘주행거리’처럼 두 주제에 공통인 단어가 검색 점수를 얻었습니다. | 시세만 묻는 재현 질문에서는 정비 자료가 0건이었고, 매도 전 타이어 공기압을 함께 묻자 아반떼 설명서 396쪽이 1위였습니다. |
| 같은 차량이 학습·시험 양쪽에 들어갈 가능성 | 기본 학습 경로에서 차량 ID 앞뒤 공백을 없애기 전에 그룹을 나눴습니다. | ID를 정리하고 빈 매각일과 중복 사건 ID를 검사합니다. 공백만 다른 동일 차량이 양쪽에 들어가지 않는 회귀 테스트를 추가했습니다. 실제 재학습에서는 시간 경계를 넘은 차량 15그룹·34행을 제외했습니다. |
| 2023년식 아반떼에 후보 모델이 가격을 표시하지 않음 | 학습 자료의 아반떼 420건은 차령 4~24년이고, 2026년에 입력한 2023년식은 차령 3년입니다. | 2023년식·45,000km는 가격을 유보했습니다. 같은 후보는 범위 안인 2016년식·100,000km에 현재 조건 공매 참고값 4,229,812원을 반환했습니다. |
| 운영 APK에서 현대 Sample 저장·조회 실패 | 운영 서버의 두 경로가 모두 HTTP 405를 반환했습니다. | 새 Spring에 Sample 설정을 주입하는 배포 경로를 추가했습니다. 같은 APK를 로컬 Spring에 연결하면 계정 저장과 재조회가 성공했고 누적거리 120,144.7km가 표시됐습니다. 운영 재검증은 새 서버 배포 후 진행해야 합니다. |

**ML 시험 결과.** 정제한 온비드 자료 14,867건 중 국산 차명·승용차 기준을 만족한 6,835건을 사용했습니다. 최종 시험 885건에서 Extra Trees의 평균 절대오차는 **126.42만 원**, 같은 시험에서 차종·차령별 중앙값을 사용한 기준 모델은 **147.63만 원**이었습니다. 서비스 규칙을 적용하면 823건에 가격을 제공했고 62건을 유보했습니다. 제공한 건만 계산한 평균 절대오차는 114.30만 원입니다.

**APK에서 확인한 가격.** Android 에뮬레이터에서 APK 1.0.4를 실행하고 후보 모델을 연결한 로컬 Spring에 임시 계정으로 로그인했습니다. 2016년식 아반떼·100,000km에 월 주행거리 1,000km와 유지비 15만 원을 입력했습니다. 분석 버튼을 누르자 현재 4,229,812원, 6개월 3,734,622원, 12개월 3,367,235원과 각 참고 범위가 화면에 표시됐습니다. 확인 후 임시 계정을 삭제했습니다. [APK 실제 화면](docs/evidence/android-1.0.4/avante-ml-local.png) · [실행에서 추출한 평가 지표](docs/evidence/2026-12-02/local-domestic-ml-metrics.json)

**남은 운영 검증.** 공개 차량 요약을 임베딩해 pgvector에 적재하고 ECS에 연결한 후, 운영 앱에서 답변의 인용을 눌러 같은 제조사 원문과 쪽수가 열리는지 확인해야 합니다. 비공개 프로젝트 문서 인용은 허용 계정으로 별도 확인해야 합니다. 이번에 학습한 모델은 로컬 후보로 보관했습니다. [검색 재현 명령과 모델 평가 조건](docs/VEHICLE-RAG-ML-CHECK.md) · [현대 Sample 배포 설정](docs/hyundai-sample-deployment.md)

## Android 앱 화면

내부 배포용 APK 1.0.2를 Android 에뮬레이터에서 실행해 촬영했습니다. 홈의 아반떼는 **예시 차량**입니다. 이미지를 누르면 크게 볼 수 있습니다.

| 로그인 | 회원가입 | 홈 |
|:---:|:---:|:---:|
| [<img src="docs/evidence/android-1.0.2/login.png" alt="이메일과 비밀번호를 입력하는 로그인 화면" width="208">](docs/evidence/android-1.0.2/login.png) | [<img src="docs/evidence/android-1.0.2/signup.png" alt="새 계정을 만드는 회원가입 화면" width="208">](docs/evidence/android-1.0.2/signup.png) | [<img src="docs/evidence/android-1.0.2/home.png" alt="예시 차량과 이동 계획, 유지비 비교, 차량 관리를 표시한 홈" width="208">](docs/evidence/android-1.0.2/home.png) |

[카카오 경로를 저장한 APK 화면](docs/evidence/android-1.0.2/route.png) · [12월 2일 APK와 모바일 웹에서 직접 확인한 기능](docs/android-ui-verification-2026-12-02.md)

**1.0.3의 경로 갱신 간격은 10초입니다.** 선택한 경로의 첫 계산 후 화면이 열려 있는 동안 다시 조회합니다. 다른 화면으로 이동하거나 앱이 백그라운드로 가면 자동 조회를 멈춥니다.

**Android 1.0.4**는 차량 자료 필드를 거절하는 구버전 서버에서도 추천 질문으로 일반 상담을 받을 수 있습니다. 차량 자료를 받지 않은 답변에는 인용이 제공되지 않았다고 표시합니다. 현대 Sample 가져오기는 전용 Spring 경로가 배포된 서버에서 동작합니다. [현대 Sample 배포 및 오류 구분](docs/hyundai-sample-deployment.md)

12월 2일, 같은 서명 APK를 Android 에뮬레이터에서 실행해 임시 계정으로 확인했습니다.

| 현대 Sample · 로컬 Spring | AI 추천 질문 · 운영 서버 |
| --- | --- |
| <img src="docs/evidence/android-1.0.4/hyundai-sample.png" width="260" alt="계정에 저장한 현대 샘플을 다시 조회한 화면"> | <img src="docs/evidence/android-1.0.4/ai-vehicle.png" width="260" alt="2023년식 아반떼를 선택하고 운영 서버에서 받은 추천 질문 답변"> |
| 현대 개발자 콘솔의 Sample Test 차량을 가져와 저장한 뒤 다시 조회했습니다. 화면에 누적거리 120,144.7km가 표시됐습니다. 운영 서버의 가져오기와 조회 요청은 모두 HTTP 405였습니다. | 2023년식 아반떼를 선택하고 ‘지금 팔아도 괜찮을까요?’를 전송했습니다. 가격과 보유비용 입력이 더 필요하다는 답변이 표시됐습니다. 차량이 없는 계정에서도 답변을 확인했습니다. 운영에서 문서를 인용한 답변은 아직 확인하지 못했습니다. |

공개 차량 자료를 상담에 연결하려면 검토된 `public_vehicle` 컬렉션을 pgvector에 색인하고 배포 버킷의 `data/rag/pointers/<SHA256>.json`에 해당 포인터를 둡니다. ECS 서비스 스택의 `PublicVehiclePointerSha256`에 파일의 SHA-256을 지정하면 API가 해시와 자료 용도를 검사한 뒤 차량 검색 워커에 전달합니다. 프로젝트 문서는 기존 `DRIVEMATE_KNOWLEDGE_ALLOWED_EMAILS`의 허용 계정만 조회할 수 있습니다.

차량 정보를 등록하고 **현재 조건의 공매 참고 가격, 향후 보유 시나리오, 판단 근거**를 함께 확인하는 차량 관리·분석 프로젝트입니다. 차량 가격은 ML이 계산하고, GPT는 차량·정비·이동 계획에 관한 일반 상담과 근거 설명을 담당합니다. 프로젝트 문서 검색은 별도의 허용 계정 기능입니다.

**현재 기본 백엔드는 Spring Boot입니다.** Python은 데이터 수집·전처리·학습·추론·문서 검색 작업을 담당합니다. `backend/app/`에 남아 있는 FastAPI 코드는 이전 구현이며 기본 실행 서버가 아닙니다.

[팀 작업 분담](docs/TEAM-HANDOFF.md) · [전체 구조](docs/ARCHITECTURE.md) · [문서 수정 위치](docs/DOCUMENT-CHANGE-MAP.md) · [이 저장소의 GitHub Actions](https://github.com/cloud-project-mobility/261128/actions)

배포 웹 로그인과 비밀번호 변경은 [계정 사용 안내](docs/ACCOUNT-ACCESS.md)를 확인하세요. 준비된 소유자 계정의 최초 비밀번호는 사용자가 나중에 WSL 도우미에서 직접 설정하기로 했으며, 아직 변경하지 않았습니다. 일반 사용자는 웹에서 회원가입할 수 있습니다.

## 2026년 11월 29일 인수본

미국 AWS Academy 교육용 웹은 독립 계정·차량 저장소를 사용합니다. 예시 차량으로 둘러보거나 직접 가입할 수 있습니다. [교육용 웹](https://hb1cl5efq8.execute-api.us-east-1.amazonaws.com) · [교육용 기능·운영비·검증](docs/ACADEMY-DEPLOYMENT.md) · [요청 흐름부터 배포·복구까지 아키텍처 설명](docs/ACADEMY-ARCHITECTURE.md)

처음 실행하는 팀원은 [로컬 시작·검증·실제 자료 연결](docs/FINAL-STATUS.md)을 참고하세요. [요구사항 대응표](docs/REQUIREMENTS-TRACEABILITY.md), [16쪽 발표 교체 원고와 데모](docs/PRESENTATION.md), [FinOps 실험](docs/FINOPS-EVALUATION.md)에 제출 자료를 모았습니다.

이 저장소는 11월 29일 작업본 `a0c82c0`에서 소스와 제출 자료를 인계받았습니다. 아래 이전 배포의 커밋 번호와 Actions 실행 링크는 당시 작업 기록을 가리킵니다.

## 기존 운영 기록과 이번 변경

2026년 11월 5일 운영 기록: **ECS Fargate API revision 6·cycle revision 6와 공개 HTTPS/WSS 서비스**. **[DriveMate 웹 열기](https://d2a3l7qimjk3ir.cloudfront.net)**. 기존 RDS를 재사용하며 첫 데이터 사이클·API 집계 갱신이 성공했고 당시 주간 요청과 시간 단위 worker 예약을 활성화했습니다. 이번 소스에는 03:00 KST 일일 증분 갱신과 큐 확인 후 기동하는 worker가 있으며 실제 예약 변경은 미검증입니다. 이전 EC2·CloudFront·VPC origin 정리도 완료했습니다. 공개 저장소의 소스와 별도로 준비한 비공개 데이터가 필요한 기능을 구분합니다.

**11월 5일 UI 03 배포 기록의 소스는 `9c50cfc9`, 이미지는 v7입니다.** 당시 공개 상태 응답과 HTML·웹 번들의 해시를 검증했습니다. 같은 소스의 [당시 Android APK 빌드](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/41861259652)는 내부용 APK 생성·정적 검사를 완료했으며, 실제 휴대전화 검증은 아직입니다. [UI 03 변경·검증 범위](docs/UI-03.md)

아래 표의 ECS·APK·RAG 실행은 당시 운영 기록입니다. 이번 코드에서 다시 확인한 항목과 실측값은 [11월 29일 인수 기록](docs/FINAL-STATUS.md)에 있습니다.

| 영역          | 구현·검증 상태                                                                                                | 실행 조건·남은 일                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 프런트엔드    | React Native / Expo / TypeScript. UI 03 홈·AI 상담·이동 계획·내 차, 단계별 가입·차량 등록 운영 반영           | 공개 화면·파일 검증과 새 내부용 APK 생성·정적 검사 완료. 모바일 실기기 검증은 별도                                                                                |
| Android APK   | UI 03 소스 `9c50cfc9`의 내부용 APK 생성·서명·권한·ABI·내장 API 주소 및 비밀값 검사 완료                       | [APK 안내](docs/ANDROID-APK.md). debug 서명·versionCode 1. 최신 APK의 에뮬레이터·실제 폰·앱 API 호출 미검증; 이전 버전의 System UI ANR 관측은 별도 이력           |
| Spring API    | Spring Boot 4.1.2 / Java 17 / JDBC. 로그인, 비밀번호 변경, 계정별 차량·백업, 가격·분석·문서·상담 API          | ECS API revision 6·Nginx 정상, 기존 RDS 재사용. 최신 로그인·상담·로그아웃 확인; Kakao 검증은 revision 3 이력                                                      |
| 가격 모델     | 온비드 정제 2,197행 기반 Random Forest. AWS HTTPS 지원 차량·템플릿 응답 확인                                  | 14,867행 새 모델은 평가 후보이며 서비스에 승격하지 않음. 모델·데이터는 공개 저장소 제외                                                                           |
| GPT 상담·설명 | ECS revision 6에서 유료 상담 1건 `gpt-6-astra` 응답 확인. 가격은 `random_forest_log`가 계산하고 LLM 생성 아님 | 연결·응답 구조 확인이며 일반 정확도 평가가 아님. 이전 [문서 평가 10건](docs/RAG-EVALUATION-20261104.md)은 자동 8/10, 추가 원문 대조 결과 별도                     |
| 문서 RAG      | 6개 문서·83개 청크. RDS pgvector 적재와 최종 ECS HTTPS 검색·권한 검증 완료                                    | 공개 경로에서 출처 6개·다른 계정 403 확인. 이 검증은 `use_llm=false` 검색이며 새 LLM 품질 평가가 아님                                                             |
| 실시간 위치   | 웹에서 같은 계정 기기의 최근 위치 중계·중지, 다른 계정 격리                                                   | AWS HTTPS/WSS에서 합성 좌표로 검증. 이 동기화 화면은 웹 전용이며 Android APK에서는 미지원                                                                         |
| 데이터 사이클 | 첫 ECS 실행 성공, S3와 공개 API 집계 일치. 새 API cycle 정제 2,187행                                          | 이전 배포에 주간 요청·시간 단위 worker 예약이 기록됨. 새 일일 예약은 미배포. 새 후보의 모델 자동 승격 없음; 첫 정기 실행 관측은 별도                                                                   |
| CI            | 이전 커밋 `76ae3787`의 Spring·Python·웹·release 성공 이력                                                     | 11월 5일 UI 03 [CI 실행](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/41861245740)은 성공으로 종료. 11월 29일 로컬 코드의 원격 CI는 대기 |
| AWS / CD      | Fargate 1 task·CloudFront 정상, 공개 검증·이전 EC2 정리 완료. 현재 이미지 ECR 기본 OS 검사 완료               | **CD 미활성**: GitHub OIDC 조회가 조직 SCP에 거절됨. 후속 배포 작업은 의도대로 건너뜀                                                                             |

공개 clone에는 **소스·테스트·기술 문서·코드 전용 노트북**이 있습니다. API 키, 계정 DB, 원시·정제 데이터, 학습 모델, 원본 Word/PPT, 문서 본문·검색 인덱스, 데이터가 내장된 Colab 사본은 포함하지 않습니다.

## 사용자 흐름과 기능

1. **계정 만들기 → 차량 등록** 순서로 시작합니다. 기존 계정은 **이미 계정이 있어요**를 선택합니다. 제조사·모델·연식, 구동 방식, 주행거리를 확인하고 **등록하고 시작하기**를 누르면 실제 계정 차량 저장 후 홈으로 이동합니다.
2. **홈**에서 선택한 차량과 다음 이동·점검 항목을 봅니다. 공매 가격은 같은 로그인 세션·차량 정보로 분석한 결과가 있을 때만 표시하며, 아직 없거나 근거가 부족하면 가격을 만들지 않습니다.
3. **AI 상담**에서 질문을 직접 보내거나 차량 조건·유지비를 확인합니다. **입력 확인하고 공매 가격 분석**은 ML만 실행하고, **AI에게 보내기**는 별도로 유료 GPT 상담을 요청합니다. 가격 숫자와 미래 보유 조건의 비교는 ML 결과로 제공합니다.
4. **내 차**에서 최대 3대의 차량, 주행·정비 기록을 관리합니다. 카탈로그 사진은 차종 참고 이미지이며 실제 차량의 상태 증빙이 아닙니다.
5. **이동 계획**에서 예정·완료 기록을 구분하고, 도착 시간과 운전·도보·여유 시간으로 출발을 계획합니다. GPS 기록과 알림은 사용자가 직접 시작합니다.
6. 상단 계정 아이콘의 **내 계정**에서 보안·외부 연동·백업을 펼칩니다. **참고 자료 → 가격 분석 상세 / 프로젝트 자료**로 기존 분석·문서 화면에 들어갑니다. 프로젝트 문서 검색은 서버가 사전 허용 계정인지 검사합니다.

계정 없이 둘러보는 보조 경로도 유지합니다. **예시 차량으로 둘러보기**는 합성 차량·기록을, **내 차량으로 시작하기**는 빈 기기 기록을 사용합니다. 로그아웃 상태의 설정은 로그인 폼을 먼저 보여 주며, 기존 기기 사용자는 **기기 설정 보기**를 눌러 운전·알림 및 데이터 관리를 펼칠 수 있습니다.

기기 기록 전체가 자동으로 계정에 동기화되지는 않습니다. 로그인 중 차량을 등록·수정하면 차량 API로 저장하고, 주행·정비·이동 계획의 **계정별 서버 백업은 사용자가 직접 저장·복원**합니다. 초기화·복원 확인과 진행 중인 주행 보호는 유지합니다. 로그인 토큰과 상담 대화·가격 결과는 메모리에 두며, 앱이나 웹을 다시 열면 재로그인이 필요합니다.

기존 **가격 분석 상세**의 오프라인 가치 비교는 별도 합성 계산입니다. 0·6·12·24개월의 가치·입력 유지비·목표 매도가·최소 보유기간을 비교하지만 미래 변화는 가정이며 통계적 신뢰구간이 아닙니다. 새 홈의 실제 ML 결과와 섞어 표시하지 않습니다.

로컬 기본 실행의 지도·캘린더 외부 연동은 명시적인 예시 데이터입니다. AWS 배포의 Kakao 장소·경로 API는 실제 호출을 확인했으며, 현대 차량 연동은 연결 준비 단계로 실차 API 구현·차량 동의·검증이 미완료입니다.

웹의 **이동 계획 → 실시간 위치**에서는 로그인한 같은 계정의 기기를 연결하고, 내 기기 위치 전송을 직접 시작·중지할 수 있습니다. Spring WebSocket으로 최근 위치만 중계하며 좌표를 DB나 이동 경로 이력에 저장하지 않습니다. 카카오 지도는 별도로 연결한 경우에만 불러옵니다. 휴대전화·PC의 위치이며 현대 차량 자체의 위치 조회가 아닙니다. [위치 연결](docs/REALTIME-LOCATION.md) · [웹 지도 설정](docs/LIVE-MAP.md)

### UI 03과 이전 화면

FE-test의 입력 접근성·분석 적용/취소·결과 포커스·주행 저장 오류 안내를 현재 UI에 맞춰 선별 반영했습니다. [반영 범위와 검증 기록](docs/FE-TEST-UI-PORT.md)을 확인하세요. 아래 운영 UI 03 이미지와 별개인 소스 개선이며 새 운영 배포·APK 검증을 뜻하지 않습니다.

UI 03은 **홈 / AI 상담 / 이동 계획 / 내 차**의 4개 탭과 별도 계정 화면으로 정리했습니다. 작은 화면에서는 하단 탭, 넓은 화면에서는 상단 탐색을 사용합니다. 로그인·차량 등록은 한 단계씩 진행하고, 관리 기능은 접힌 메뉴에 둡니다. [화면별 동선과 검증 상태](docs/UI-03.md)를 참고하세요.

2026-11-05 운영 웹에서 캡처한 화면입니다. **예시 차량·비로그인 상태**로 공매 가격은 표시하지 않습니다. 실제 사용자 차량이나 유료 상담 결과 화면이 아닙니다.

![운영 UI 03 홈 — 예시 차량·비로그인](docs/evidence/2026-11-05/public-home-desktop.jpg)

![운영 UI 03 AI 상담 — 예시 차량·비로그인](docs/evidence/2026-11-05/public-ai-desktop.jpg)

[2026-11-04 데스크톱 화면](docs/evidence/2026-11-04/current-ui-desktop.png)과 [모바일 화면](docs/evidence/2026-11-04/current-ui-mobile.png)은 **UI 03 이전 구현 기록**입니다. 최신 화면 이미지나 새 배포·APK의 증거로 사용하지 않습니다. [차량 사진 출처·이용 조건](docs/VEHICLE-PHOTOS.md)

## 시스템 구조

```mermaid
flowchart LR
    UI["Expo 앱 / 웹"] --> API["Spring Boot HTTP API"]
    API --> DB["계정·차량 저장<br/>로컬 H2 / AWS RDS PostgreSQL"]
    API --> ML["Python 작업 프로세스<br/>가격 추론"]
    API --> REPORT["사전 생성된 분석 집계 JSON"]
    API --> RAG["Python 문서 검색<br/>BM25 + 벡터 검색"]
    API --> ASSISTANT["Python 일반 상담<br/>검증된 차량·기록 근거"]
    ASSISTANT --> LLM
    ML --> MODEL["검증된 Random Forest 모델"]
    RAG --> INDEX["AWS RDS pgvector<br/>로컬 검증용 벡터 파일"]
    ML --> LLM["OpenAI · 근거 선택"]
    RAG --> LLM
```

Spring이 인증·접근 권한·입력 검증·요청 한도를 처리하고, 고정된 Python 작업을 제한된 프로세스로 호출합니다. 프런트엔드가 Python HTTP 서버나 OpenAI에 직접 연결하는 구조가 아닙니다.

| 구성           | 기술                                                                                      |
| -------------- | ----------------------------------------------------------------------------------------- |
| 앱·웹          | Expo SDK 57, React Native 0.86, React 19, TypeScript                                      |
| API·계정 저장  | Java 17, Spring Boot 4.1.2, JDBC, H2 / PostgreSQL                                         |
| 분석·학습      | Python 3.12, scikit-learn, Random Forest / Extra Trees 비교                               |
| 설명·검색      | GPT `gpt-6-astra`, `text-embedding-3-small` 1,536차원, BM25 + RRF                         |
| AWS 운영 구성  | CloudFront → ALB → ECS Fargate의 Nginx·Spring·Python, RDS, S3, SQS                        |
| 검증·배포 설정 | GitHub Actions, JUnit, Python unittest, Playwright, 코드 전용 이미지·ECR digest 배포 설정 |

목표 API task는 **1 vCPU·3 GiB·replica 1**입니다. 위치 중계가 메모리에 있어 배포 교체 중 재연결이 필요합니다. 별도 cycle task는 SQS 메시지를 한 번 확인하고 종료합니다. 코드만 이미지에 넣고 비공개 모델·집계는 S3에서 해시를 검증해 읽습니다. DB 스키마·문서 색인·소유자 초기화는 일반 API task에서 실행하지 않습니다. [컨테이너 실행 계약](infra/containers/README.md)

## 로컬 실행

아래 명령은 **Linux / WSL의 Bash**에서 저장소 루트를 기준으로 실행합니다. Node.js 24와 npm, 백엔드 실행에는 JDK 17 이상이 필요합니다. Maven 래퍼는 처음 실행할 때 배포본을 내려받고 체크섬을 확인합니다.

### 1. 소스 설치와 예시 화면

```bash
git clone https://github.com/cloud-project-mobility/261128.git
cd 261128
npm ci
npm run web
```

브라우저에서 **예시 차량으로 둘러보기**를 선택하면 홈·내 차·이동 계획을 서버 없이 확인할 수 있습니다. 아직 공매 분석을 실행하지 않았다면 홈에는 가격이 표시되지 않습니다. 이 둘러보기에는 API 키·학습 모델·서버 계정이 필요하지 않습니다. `npm start`, `npm run android`, macOS의 `npm run ios`로 모바일 개발을 시작할 수도 있습니다.

### 2. Spring 계정·차량 API까지 실행

별도 터미널 A에서:

```bash
npm run build:backend
npm run backend
```

API는 `http://127.0.0.1:18085`에서 실행됩니다. 기본값은 로컬 H2와 외부 제공자 `mock` 모드입니다.

별도 터미널 B의 같은 저장소에서 실행합니다. 앞서 웹 서버를 켜 두었다면 포트가 겹치지 않도록 종료한 뒤 실행하세요.

```bash
npm run web -- --localhost --port 8081
```

`http://127.0.0.1:8081`에서 **계정 만들기 → 로컬 테스트 계정 만들기 → 차량 등록**으로 진행합니다. 이미 기기 체험을 시작했다면 상단 **로그인 및 설정 → 회원가입으로 전환**을 선택합니다. 서버 주소를 확인·변경하려면 **서버 설정 펼치기 → 서버 연결 확인**을 사용합니다. 로컬 HTTP 웹의 API 기본 주소는 `http://127.0.0.1:18085`입니다. `http://127.0.0.1:18085/api/v1/health`에서도 Spring 상태를 확인할 수 있습니다.

HTTPS 웹은 현재 웹 주소를 API 기본값으로 사용합니다. 별도 API 주소가 필요하면 빌드 시 `EXPO_PUBLIC_API_BASE_URL`을 설정하고 서버의 CORS 허용 주소도 맞춥니다. 이 공개 변수에는 API 주소만 넣습니다. 모바일에서 `127.0.0.1`은 휴대전화 자신이므로 기기에서 접근할 수 있는 서버 주소가 필요합니다.

웹 위치 권한은 HTTPS 또는 localhost에서 사용합니다. 카카오 지도에는 JavaScript SDK용 공개 키 `EXPO_PUBLIC_KAKAO_JAVASCRIPT_KEY`와 실제 웹 주소의 도메인 등록이 필요합니다. GitHub Actions도 같은 이름의 저장소 **변수**를 사용합니다. OpenAI·온비드·카카오 REST·현대 Client Secret은 공개 변수에 넣지 않습니다.

### 3. 실제 ML·GPT·RAG 사용

기본 서버가 켜졌다는 사실만으로 실제 모델과 문서 검색이 준비되지는 않습니다.

| 기능             | 추가 준비                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------- |
| 온비드 신규 수집 | 승인된 API 키. [수집·전처리 안내](docs/ONBID-DATA.md)                                     |
| 가격 추론        | Python 환경, ML 의존성, 검증된 모델 파일·해시·서버 경로. [모델 안내](docs/ONBID-MODEL.md) |
| 분석 집계        | 성공한 사이클의 집계 파일. [반복 분석 안내](docs/CYCLE.md)                                |
| GPT 상담·설명    | 서버의 OpenAI 키와 설명 허용 설정                                                         |
| 문서 검색        | 승인·가림 처리한 문서, 임베딩 인덱스, OpenAI 키, 허용 계정. [RAG 안내](docs/RAG.md)       |

기존 비공개 자료를 준비한 환경의 실행 절차는 [팀 인수 안내](docs/TEAM-HANDOFF.md)를 따릅니다. `scripts/run-local-backend.py`는 해당 자료와 정해진 경로가 이미 있는 환경용이며, 새 clone만으로 실행하는 시작 명령이 아닙니다. 키와 개인정보는 Git에 올리지 않습니다.

## 데이터 수집·분석 사이클

```mermaid
flowchart LR
    A["온비드 API"] --> B["원본 저장<br/>조건·시각·해시 기록"]
    B --> C["전처리<br/>중복·단위·결측·제외 사유"]
    C --> D["시간·그룹 분리<br/>모델 비교와 평가"]
    D --> E["집계 JSON<br/>HTML·SVG 시각화"]
    E --> F["Spring 분석 API<br/>화면에서 확인"]
```

`backend/scripts/onbid_pipeline.py`가 사이클을 실행합니다. 실패한 실행이 마지막 성공 결과를 덮어쓰지 않으며, 새 후보 모델을 서비스 모델로 자동 교체하지 않습니다. 운영 경로는 EventBridge → SQS → 별도 ECS 일회 worker → S3 집계 → API의 집계 갱신이며 첫 실행과 공개 API 갱신이 성공했습니다. 새 일일 경로는 03:00 KST 큐 요청, 변경 사건 병합과 정제, 조건부 S3 게시, 실제 기준일 조회로 이어집니다. 로컬 재생 결과와 배포 전·후 확인 명령은 [일일 배치 운영 문서](infra/aws/ECS-CYCLE-SCHEDULE.md)에 있습니다.

현재 모델 데이터의 **개찰일 기준 조회 기간은 2025-11-04~2026-11-03**이며 실제 수집일은 2026-11-04입니다. 원본 5,268행 → 승용 범주 2,284행 → 정제 2,197행이며, 폐차·고철·점검용·다수 차량 묶음과 단위가 불명확한 자료를 구분했습니다.

첫 ECS API 사이클은 같은 조회 기간에 13회 호출하여 원본 5,268행 → 승용 범주 2,284행 → 정제 **2,187행**을 만들었습니다. 전체 제외 3,081행과 반복 물건 그룹 154개를 보고했으며 S3 완료 표식·집계 저장, 예약된 API 호출 0건, 빈 SQS·DLQ를 확인했습니다. 이 실행 결과는 기존 서비스 모델의 2,197행 학습본과 구분하며 모델을 자동 교체하지 않습니다.

추가로 받은 온비드 목록 **54,815건을 정제해 14,867건**을 확보했습니다. 기존 기준본과 동일한 사건은 2,187건이고 새 사건은 12,680건입니다. 원본 해시·제외 사유·반복 물건 그룹·민감 차량 속성을 검사했으며, 로컬 내보내기 파일의 가져오기 완료와 원 수집의 완전성은 구분합니다. 이 자료로 후보를 학습·평가했지만 **서비스 모델과 RAG 인덱스는 기존 검증본을 유지합니다**. [가져오기·전처리](docs/ONBID-DATA.md) · [후보 평가와 한계](docs/ONBID-MODEL-CANDIDATE-v3.md)

## 모델과 성능 평가

중앙값 기준 모델, Random Forest, Extra Trees를 비교해 검증 구간 MAE로 **로그 가격 Random Forest**를 선택했습니다. 시간순 훈련·검증·구간 보정·최종 시험을 나누고, 물건관리번호 기준 그룹이 시간 경계에 걸치면 제외했습니다. 물건관리번호만으로 모든 물리 차량의 중복을 식별할 수 있는 것은 아닙니다.

| 평가 범위                                  |  표본 |        MAE | 해석                            |
| ------------------------------------------ | ----: | ---------: | ------------------------------- |
| 전체 최종 시험                             | 341건 | 236.15만원 | 전체 시험 결과                  |
| 사전에 정한 가격 제공 조건에 맞는 부분집합 | 262건 | 134.74만원 | 제공률 76.83%, 나머지 79건 유보 |

조건부 결과는 전체 성능을 대신하지 않습니다. 예측 대상은 **공매 낙찰가격**이며 소비자 중고차 시세·확정 매입견적과 다릅니다. 미래 표시는 시장 조건을 고정하고 차령·주행거리를 바꾼 시나리오로, 실제 미래 시장가격이나 최적 매도일을 검증한 결과가 아닙니다. 사고·정비·세대·트림 정보와 보유비용 데이터도 충분하지 않습니다.

상세 분할·오차·제공 조건은 [모델 문서](docs/ONBID-MODEL.md), 재현 코드는 [코드 전용 노트북](notebooks/README.md)에 있습니다. 기존 원본 부스팅 노트북의 점수를 현재 차량 모델 성능으로 사용하지 않습니다.

남은 제품 작업은 **실제 ML 결과와 사용자의 매도 목표·최소 보유기간을 함께 적용하는 추천 흐름**, 실제 미래 시장가격 검증과 보유비용 근거 확보입니다. 현재 오프라인 합성 계산의 매도 조건 비교를 이 ML 통합의 완료로 표현하지 않습니다. 신규 차량 관련 RAG 자료 확대, 팀원 모바일 검증, 원본 PoC·중간보고서·PPT 수정도 남아 있습니다.

## RAG 구성과 문서 사용

문서 검색은 가격 모델과 분리되어 있습니다. 현재 6개 문서는 PoC·중간보고서·발표자료 사본, 온비드 공식 목록·상세 설명, 검증된 모델 평가 기록입니다.

- 개인정보를 가린 본문을 `text-embedding-3-small`로 임베딩합니다.
- 한국어 BM25와 코사인 검색 결과를 RRF로 결합하고 중복 상위 절을 정리합니다.
- 문서명·절/문단·슬라이드와 `계획 / 보고 / 공식 / 코드 검증` 상태를 보존합니다.
- GPT는 검색된 출처 ID를 선택합니다. 근거 부족은 보류하고, LLM 실패는 검색 결과만 제공하는 상태로 구분합니다.
- 로컬 파일 검색은 `DRIVEMATE_RAG_BACKEND=local`을 명시합니다. AWS의 기본 `pgvector` 경로는 RDS 적재와 최종 ECS HTTPS 검색으로 검증했습니다.

추가 자료는 용도에 맞게 분리합니다. 규정·설명문은 RAG 후보, 가격표·잔가율은 단위와 조건이 보존되는 구조화 조회 후보, 공매 낙찰 사례는 정제 후 모델 학습 후보입니다. 행정상 시가표준액을 시장가격으로 취급하거나 모든 숫자표를 문서 검색에만 맡기지 않습니다.

작은 확인용 질문 10개에서 Recall@3은 0.90이었습니다. 개발자가 만든 평가이며 일반 정확도나 환각 방지를 보장하지 않습니다. 검색만 요청해도 질문 임베딩 비용이 발생합니다. [검색·권한·평가 상세](docs/RAG.md)를 확인하세요.

## 테스트와 CI/CD

```bash
npm run check
npm run check:backend
npm run build:backend
npx playwright install chromium
EXPO_NO_DOTENV=1 npm run export:web
DRIVEMATE_WEB_STATIC=1 npm run test:integrated -- tests/e2e/valuation.spec.ts tests/e2e/onbid.spec.ts tests/e2e/backend.spec.ts
```

통합 검사는 별도 H2 메모리 DB와 Spring `18086`, 웹 `18087`을 사용합니다. ML/RAG 화면의 합성 응답 검사는 실제 모델 성능이나 유료 API 호출 검증을 의미하지 않습니다. Python 의존성과 검사는 [CI 워크플로](.github/workflows/ci.yml)에 고정되어 있습니다.

이전 커밋 `76ae3787`의 원격 CI에서 `spring`, `python`, `web`, `release`가 모두 성공했습니다. 이전 실행 코드 `b00bf8e`의 로컬 세부 검증은 Spring 57개, 프런트 98개, 위치 브라우저 12개, 컨테이너 준비 로직 11개가 통과했습니다. 실제 컨테이너의 비루트 권한·읽기 전용 루트·프록시 Origin·합성 위치 중계와 AWS 공개 경로를 확인했습니다. 현재 배포 소스 `9c50cfc9`의 [원격 CI](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/41861245740)는 진행 중입니다. v7 컨테이너의 비루트·읽기 전용 실행, 프록시 Origin·합성 위치 중계와 공개 화면 파일 검증은 별도로 통과했습니다.

기본 DriveMate CI는 **웹 export**, Spring JAR, 코드 전용 배포 ZIP을 만듭니다. 별도 [Android APK 작업](docs/ANDROID-APK.md)은 debug 키로 서명한 내부용 standalone release APK를 생성·검사하며, [첫 빌드](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/41839693866)가 성공했습니다. Android/iOS 실기기 시험·스토어 배포·IPA 생성은 수행하지 않았습니다. ECS용 CD는 성공한 main CI의 JAR·웹 산출물을 코드 전용 이미지로 만들고 ECR digest를 배포하도록 준비했습니다. **현재 GitHub OIDC 조회가 조직 SCP에 거절되어 CD 활성화는 차단된 상태**입니다. Kubernetes 설정은 렌더링만 검사했으며 실제 클러스터는 없습니다. [CI/CD 안내](docs/CICD.md)와 [AWS 실제 상태](infra/aws/DEPLOYMENT-STATUS.md)를 참고하세요.

이전 GitHub 장애 당시 지연됐던 실행 코드 업로드는 `b00bf8e`로 완료했습니다. [해당 CI 실행](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/41822100409)은 2026-11-04 11:38:54 UTC에 성공했으며 `spring`, `python`, `web`, `release`가 모두 통과했습니다.

월 20만원은 운영 목표이며 확정 상한이 아닙니다. 준비 시 계산한 Fargate 실행비 참고값은 약 **US$47/월**이고, RDS·ALB·S3·CloudFront·로그·외부 API 사용료 등이 추가됩니다. 현재 RDS는 PostgreSQL 18.6, `db.t4g.micro`, Single-AZ, 백업 1일이며 대기 DB를 통한 자동 장애 전환은 제공하지 않습니다.

## 팀 작업과 문서

배포 완료와 전체 제품 계획 완료는 구분합니다. **실제 ML 결과에 목표 매도가·최소 보유기간을 함께 적용하는 추천**, 실제 미래 시장가격 검증·보유비용 근거, 신규 차량 RAG 자료 반영, 모바일 실기기 검증은 남아 있습니다. 14,867행 후보 모델은 운영 모델로 승격하지 않았습니다. 원본 PoC·중간보고서·PPT 수정과 차단된 자동 CD 활성화도 별도 작업입니다.

| 순서             | 담당 범위                                                      | 완료 기준                                 |
| ---------------- | -------------------------------------------------------------- | ----------------------------------------- |
| 1. 디버깅        | 설치 재현, 로그인·차량·분석 회귀, 오류·권한·단위 검사          | 재현 가능한 버그 목록과 수정 후 검증      |
| 2. 백엔드·데이터 | Spring API 계약, 추가 데이터 전처리, PostgreSQL/pgvector, 배포 | API 계약·모델 평가·실제 저장 및 배포 검증 |
| 3. 프런트엔드    | API 연결, 결과·유보·출처·오류 표시, 반응형·접근성              | 실제 응답과 화면 일치, 시연 흐름 검증     |

- [팀 인수·분담 안내](docs/TEAM-HANDOFF.md): 담당별 파일, 실행 순서, 남은 작업.
- [원본 문서 수정 위치](docs/DOCUMENT-CHANGE-MAP.md): PoC·중간보고서·PPT·기존 노트북의 교체 항목.
- [문서 수정 프롬프트](docs/DOCUMENT-UPDATE-PROMPT.md): 원본 양식을 유지한 최신 구현 반영 지침.
- [인수 메모](docs/DELIVERY-NOTES.md): 실제 검증 범위, 로컬 실행과 AWS 상태.

원본 Word·PowerPoint와 데이터가 내장된 노트북은 비공개 팀 폴더에서 관리합니다. 원본 문서 자체의 수정은 아직 완료하지 않았습니다.

## 저장소 구조

```text
src/app/          Expo Router 화면
src/screens/      홈·AI 상담·계정·차량·이동 계획·참고 자료 화면
src/components/   공통 UI·테마·차량 이미지
src/domain/       상태 전이·입력 검증·계산·단위 테스트
src/state/        기기 저장·복구·상태 관리
src/services/     API 연결·위치·알림·백업
backend-spring/   현재 Spring HTTP API·계정·JDBC·외부 연동
backend/scripts/  온비드 수집·전처리·모델·분석·RAG 작업
backend/app/      이전 FastAPI 구현, 기본 실행 경로에서 제외
notebooks/        데이터 없는 코드 전용 모델 비교 노트북
scripts/          로컬 실행·웹 제공·통합 검증 도구
tests/e2e/        브라우저 통합 검사
infra/aws/        인프라·Nginx·배포·SQS worker 설정
infra/containers/ 코드 전용 이미지·런타임·검증
infra/k8s/        Kubernetes 렌더링 검증용 설정, 실제 클러스터 없음
.github/workflows/ CI 및 수동 CD
docs/             설계·검증·데이터·팀 인수 문서
```

## 기존 기능의 제한과 출처

Kakao·Google 연동 경계와 Kakao 웹 SDK 키·허용 도메인 설정은 준비했습니다. Kakao 장소·경로 서버 API는 앞선 운영 배포에서 검증했지만 실제 휴대전화의 지도·길안내와 Google 연동 검증은 미완료이며 현대 실차 연결은 미지원입니다. 저장한 이동 계획에서도 **앱에서 길안내 시작**을 누르면 DriveMate 지도에서 경로를 확인합니다. 계정 이메일 확인·비밀번호 복구, 백업 자동 병합은 제공하지 않습니다. 이전 Python 서버의 계정·토큰 자동 이전도 지원하지 않습니다. [외부 연동](backend-spring/PROVIDERS.md)과 [연동 범위](docs/INTEGRATION.md)를 참고하세요.

GPS는 앱이 활성화된 동안 측정하며 화면 잠금·다른 앱 전환 시 멈춥니다. 기존 이동 경로 도식은 실제 지도가 아닙니다. 실시간 기기 위치 화면의 카카오 지도는 별도 SDK 키·도메인 설정과 사용자의 연결 동작이 필요합니다. 기기 저장은 암호화된 클라우드 보관함이 아니며 삭제에 대비해 사용자가 백업해야 합니다.

차량 일러스트는 사용자 제공 Penpot 원안에서 가져왔고 출처는 [UX 조사](docs/UX-AUDIT.md)에 기록했습니다. 추가 차량 사진은 [사진 출처·이용 조건](docs/VEHICLE-PHOTOS.md)을 따릅니다. 자동 검사와 구현 점검을 실제 사용자 연구 또는 모바일 실기기 검증으로 표현하지 않습니다.

웹 푸시는 서울 ECS가 기존 DB에 기기·일정별 예약을 저장한 뒤 발송합니다. 발송 기준은 일정 또는 권장 출발 10분 전이며, 오프라인이나 운영체제 설정에 따라 수신 시각은 달라질 수 있습니다. VAPID 서명 키는 서버에서 한 번 생성해 DB에 보관합니다. 알림의 **주행** 또는 본문을 누르면 같은 계정의 내비가 목적지를 엽니다. 예약 당시의 로그인이 유효하면 알림 전용 HttpOnly 쿠키와 일회성 클릭 정보로 세션을 이어갑니다. 만료됐다면 같은 계정으로 로그인한 뒤 목적지를 엽니다. Firefox에서 시험 일정과 실제 Mozilla Push 구독을 사용해 모든 DriveMate 탭을 닫은 후 데스크톱 알림에 일정 이름·목적지·주행 동작이 전달되는 것을 확인했습니다. [Web Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API) · [iOS 홈 화면 웹 푸시](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

현대 개발자 계정의 공식 Sample API에서 차량 등록에 사용하는 값은 누적거리입니다. 원본 단위를 km로 환산하고 제공된 관측 시각과 서버 수신 시각을 구분합니다. 첫 등록의 차량 이름·2016 아반떼 AD·가솔린·내연기관은 수정할 수 있는 DriveMate 예시입니다. 다시 연결하면 계정에 저장된 샘플 차량의 정보를 먼저 사용합니다.

### 일정에 맞춘 출발 알림

주간 계획표의 **이 일정의 출발 시간 계산**에서 도착 시각을 가져온 뒤 출발지와 목적지를 선택한다. **현재 위치를 출발지로**를 누르면 그때의 GPS 좌표를 한 번 읽는다. 두 지점을 정하면 카카오가 반환한 도로 거리와 운전시간에 도보·여유 시간을 더해 출발 시각을 계산한다. 미래 교통 조회가 가능한 경우 예정 출발 시간대의 예측을 쓰고, 실패하면 조회 시점 교통으로 표시한다. 실제 GPS 주행 기록은 사용자가 주행을 끝내고 저장한 뒤 확인한다.

서울 웹에서 좌표가 있는 일반 계획의 **출발 알림**을 켜면 EventBridge Scheduler가 1분마다 Lambda를 호출한다. 서버는 저장한 출발 시각보다 예상 운전시간만큼 앞서 도로 교통을 한 번 다시 조회한다(최소 30분, 최대 3시간 전). 정체로 출발이 빨라지면 새 출발 시각 10분 전에 알리고, 이미 10분 안쪽이면 바로 알린다. 경로 조회 실패 시 기존 알림을 유지한다. 브라우저 탭이 닫혀 있는 동안 처음 저장한 두 지점을 이용한다. GPS가 바뀌면 앱에서 출발 위치를 다시 선택해야 한다. 출발지가 없는 캘린더 알림은 일정 시작 10분 전, 기본 모바일 알림은 저장 시 계산한 시각을 따른다.

[카카오모빌리티 미래 운행 정보 길찾기](https://developers.kakaomobility.com/guide/navi-api/future)
