# DriveMate 인수 및 검증 기록

2026-11-29 KST · 시작 커밋 `34b720410ba3180a34e97cfcba3d2147f8228c14`, 로컬 브랜치 `work/drivemate-20261129`. 공개 main에서 빈 작업 폴더로 인수했다. 구현 커밋은 `9e5b6ab14c2731f9dd0c4f1fa96e08ec8213e418`다. [실행 증거](evidence/2026-11-29/) · [요구사항 대응표](REQUIREMENTS-TRACEABILITY.md) · [발표 PDF](evidence/2026-11-29/DriveMate-최종발표-교체본.pdf) · [편집 가능한 PPTX](evidence/2026-11-29/DriveMate-최종발표-교체본.pptx) · [시연 대본](PRESENTATION.md) · [평가 양식](USER-STUDY.md).

후속 AWS Academy 배포는 미국 리전의 별도 서비스다. 교육용 빌드의 앱 커밋은 `4a0a025`이다. [접속·기능·비용 및 배포 검증](ACADEMY-DEPLOYMENT.md)

## 이번 실행에서 확인한 것

| 구간 | 결과와 증거 |
| --- | --- |
| 인증·저장 | 로컬 PostgreSQL 17.5와 pgvector 0.8.1, JDBC 및 psycopg TLS `verify-full`. 동시 등록 4건은 200/200/200/409, 서버 재시작 뒤 3대, 로그아웃한 토큰은 401. 별도 계정의 차량 0대, 권한 없는 문서 질의 403. [통합 실행 결과](evidence/2026-11-29/postgres-smoke.json) |
| 가격 | 같은 합성 번들에서 현재·6·12개월 분석 성공 및 수입차 유보. 첫 HTTP 호출 6,739.7ms, 후속 두 호출 86.7ms·75.7ms. 웹 브라우저 등 다른 검증이 같은 호스트에서 병행됐다. 실차 가격·SLA·Fargate 성능의 근거로 사용하지 않는다. [실행 결과](evidence/2026-11-29/postgres-smoke.json) |
| RAG | 합성 문서로 PostgreSQL 적재·재적재·벡터 검색까지 실행. 별도로 공식 공개 자료 4문서·6청크에서 개발자 질문 4개의 BM25 1순위 출처가 허용 정답에 포함됐다. 공개 평가의 임베딩·답변 생성 호출은 0건. [평가 데이터](evidence/2026-11-29/public-rag-bm25.json) |
| 일일 갱신 | 합성 사건 신규 2건 → 정정 1건(총 2건 유지) → 취소 1건(총 1건). 같은 날짜 재전달 시 원천 추가 호출 0건. 마지막 낙찰이 진행 중으로 바뀐 응답은 유보하고 명시적 취소를 확인하면 0건을 게시했다. 전부 빈 다음 날 응답은 마지막 성공 포인터를 유지했다. 변경 없는 정상 비어 있지 않은 응답은 확인일만 새로 게시한다. [실행 결과](evidence/2026-11-29/daily-replay.jsonl) · [운영·복구](../infra/aws/ECS-CYCLE-SCHEDULE.md) |
| 비용·지연 | 11월 1~14일 합성 학습, 15~17일 KST 합성 재생. 두 정책 모두 277건 완료, 대기 p50 320초/170초, p95 440초/440초. 규칙 14회·예측 17회 기동. 3일 범위의 추정 부분합은 USD 0.06213563 및 0.06456032. 실제 선기동은 기본으로 꺼져 있다. [정가·비교 범위·손익](FINOPS-EVALUATION.md) |
| 원격 공개 경로 | 기존 배포의 `/`와 `/api/v1/health`가 HTTPS 200. health는 `ok`·`live`를 반환했다. 확인한 것은 이 URL들의 응답이며 로그인·Kakao 호출·실차 통신·이번 소스 배포는 별개다. [공개 응답 식별 정보](evidence/2026-11-29/public-health.json) |
| 원격 CI | 시작 커밋의 2026-11-25 main push CI가 성공한 기록을 GitHub에서 다시 읽었다. 이 브랜치의 원격 실행·CD는 별도다. [원격 CI 45563298780](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/45563298780) |

## 자동 검증

| 검증 | 이번 결과 | 환경·범위 |
| --- | --- | --- |
| Spring Boot Maven `verify` 및 최종 테스트 | 100개 통과, 실패·건너뜀 0개 | Java 17, 격리한 테스트 DB. 패키지 검증 99개 통과 뒤 0건 사례를 더해 전체 100개를 다시 실행 |
| Python | 백엔드 88개, AWS 어댑터 85개, FinOps 19개, 컨테이너 12개, 평가 집계 3개 통과 | Python 3.12.16, 207개. 외부 공급자 호출 없이 실행 |
| 프런트엔드 | 타입 검사와 ESLint 완료, 도메인 테스트 125개 통과 | Node 24.22.3, Expo 의존성 호환 검사·웹 export 성공 |
| 배포 설정 | GitHub Actions 배포 조건 4개 통과, 서울 리전 CloudFormation 검사 통과 | 로컬 워크플로 계약과 템플릿 정적 검사 |
| 컨테이너 | 배포용 linux/amd64 이미지 빌드·8개 레이어 검증. UID/GID 10001로 구동한 Spring의 health 응답 200 | 격리한 H2·mock 공급자로 이미지 안의 JAR를 직접 실행. 운영 진입점은 필수 설정 누락 시 종료 코드 1. [이미지 검사·실행](evidence/2026-11-29/oci-image.json) |
| Android | prebuild, Hermes 바이트코드와 앱 자산 41개 확인 | [최종 파일과 도구 조건](ANDROID-APK.md). 실제 기기 검증 대기 |
| 브라우저 통합 | 최종 웹 빌드에서 데스크톱 Chromium 71/71, 모바일 Chromium 71/71 통과. 유료 설명 한도에서 가격과 기본 근거를 유지하는 경로와 국산 승용차 0건 표시 포함 | 실제 로컬 Spring + H2, 1440px 및 390px. [검사별 결과·실행 버전](evidence/2026-11-29/local-tests.json) |
| 접근성 | WCAG 자동 검사 21개 화면 상태, 위반 및 콘솔 오류 0건. 웰컴 화면에서 키보드 Tab·Enter로 홈 진입 | [범위·화면·환경](evidence/2026-11-29/accessibility.json) |

초기 브라우저 검사에서 차량 정보 펼침 버튼의 탭 순서와 웹 접근성 상태 누락을 확인했다. 또한 지연된 경로 응답의 문구 검사를 실제 사용자가 입력한 운전 시간·출처·저장 상태로 고쳤다. 위 결과는 이 수정을 반영한다.

## 시연 자료

발표 교체본은 16쪽이며 편집본에는 각 장의 발표자 노트가 있다. [파일 해시 및 쪽수 확인](evidence/2026-11-29/presentation.json). 11쪽에는 이번 웹 빌드에서 직접 연 예시 모드 화면을 넣었다. 접힌 차량 세부 정보, 보유 조건 안내와 예시 가격은 같은 빌드로 확인할 수 있다. [모바일 홈](evidence/2026-11-29/demo-home-360.png) · [모바일 비교](evidence/2026-11-29/demo-comparison-360.png) · [데스크톱 홈](evidence/2026-11-29/demo-home-1440.png) · [데스크톱 비교](evidence/2026-11-29/demo-comparison-1440.png).

합성 모델에 같은 5개 요청을 순서대로 보냈다. 전체 시간은 단발 6.71초, 상주 1.67초였고 유효 모델 로드는 4회와 1회였다. 두 방식의 응답이 일치했고 강제 시간 초과 뒤 새 프로세스에서 재개했다. [입력과 요청별 실측](evidence/2026-11-29/worker-benchmark.json) · [같은 부하로 비교한 비용과 대기시간 그림](evidence/2026-11-29/finops-replay.png).

## 로컬 실행

Node 24, Java 17, Python 3.12를 사용한다. 아래 기본 실행은 유료 키 없이 영속 H2 계정·차량과 기기 저장 기능을 제공한다. 가격 모델 미장착 상태는 실제 분석 시 준비 안내로 확인할 수 있다. 예시 진입은 별도로 표시한다.

```bash
npm ci
sh backend-spring/mvnw -f pom.xml -B verify
npm run check
npx expo install --check
npm run export:web -- --max-workers 1
python3 scripts/local-stack.py start
```

브라우저에서 `http://127.0.0.1:8081/`을 연다. 별도 터미널에서 `python3 scripts/local-stack.py status`로 API·웹 준비 상태를 확인한다. 시작한 터미널에서 Ctrl+C로 두 서버를 종료한다. 같은 디렉터리에서 다시 시작하면 계정·등록 차량이 유지된다. 기본 DB는 `backend-spring/data/`이다. 계정과 기기 기록의 수동 백업/복원은 앱에서 확인 후 진행한다.

```bash
python3.12 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements-ml.txt -r backend/requirements-rag.txt -r infra/aws/requirements-aws.txt
backend/.venv/bin/python -m pip check
backend/.venv/bin/python -m unittest discover -s backend/scripts -p 'test_*.py'
DRIVEMATE_WEB_STATIC=1 npm run test:integrated -- --workers=1
```

이번 작업 폴더에는 실행 도구와 빌드 결과가 준비되어 있다. 이 폴더에서 바로 여는 명령은 다음과 같다.

```bash
PATH="$PWD/.tools/runtime/jdk/bin:$PWD/.tools/runtime/node24/node_modules/node/bin:$PATH" python3 scripts/local-stack.py start
```

최종 소스의 HTML과 JavaScript를 실제 로컬 주소에서 내려받아 dist 파일과 대조했다. 직전 빌드에서는 임시 H2로 API·웹을 실행하고 두 프로세스의 종료를 확인했다. [최종 화면 응답](evidence/2026-11-29/final-preview.json). 사용 중 포트에서는 시작이 거절되며, 종료 직후 두 포트를 재사용해 프리뷰를 다시 시작할 수 있다. [로컬 실행 검증](evidence/2026-11-29/local-stack.json) · [재시작 확인](evidence/2026-11-29/preview-restart.json).

프로젝트의 포함 Chromium은 `npx playwright install chromium`으로 준비할 수 있다. 시스템 Chromium에서도 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`로 실행 파일을 지정할 수 있다. DB 통합을 재현하려면 pgvector가 설치된 PostgreSQL의 `initdb`와 `pg_ctl`, Java, OpenSSL을 PATH에 둔 뒤 `backend/.venv/bin/python scripts/verify-postgres.py`를 실행한다. 임시 TLS 데이터베이스·3개 트리의 합성 학습 모델·합성 문서를 사용하고 종료 시 해당 임시 폴더를 정리한다.

## 릴리스 재현

로컬 코드 릴리스 ZIP은 66,057,348바이트이며 SHA-256은 `8ec46cd9af64f29fb319d77bd7e8d6b2663fa4e57b652829e9c81b8b49528594`이다. 서버 JAR·Python 코드·정적 웹 등 파일 59개의 해시를 검증했다. ECS 빌드 컨텍스트의 입력 66개도 별도로 대조했다. 이 입력과 저장소 Dockerfile로 linux/amd64 OCI 이미지를 빌드했다. 8개 레이어의 해시, 이미지 설정과 manifest를 확인했다. 이미지 digest는 `sha256:a37c38931e8899ffc27c49df4aaa14636bfcad5a9e32cba352df57373dc8ef81`이고 TAR는 322,506,752바이트다. ECR 게시·ECS 배포 횟수는 0이다. [컨테이너 검증](evidence/2026-11-29/oci-image.json). [릴리스 검사 및 S3 정적 배포 미리보기](evidence/2026-11-29/release-verification.json).

```bash
revision=9e5b6ab14c2731f9dd0c4f1fa96e08ec8213e418
python3 infra/aws/deploy_release.py package --revision "$revision" --output release-artifacts
python3 infra/aws/deploy_release.py inspect --archive release-artifacts/code-release.zip --revision "$revision" --sha256 "$(cat release-artifacts/code-release.sha256)"
```

해당 구현 커밋을 체크아웃해 웹과 서버를 빌드한 뒤 위 명령을 실행한다. ZIP은 생성 시각에 따라 바이트 해시가 달라질 수 있다. 소스 식별자와 파일별 해시는 내부 manifest에서 확인한다.

제출용 `DriveMate-20261129.zip`에는 소스와 발표·검증 기록이 들어 있다. 별도 `DriveMate-20261129.bundle`은 같은 내용을 Git 커밋으로 전달한다. 기준 커밋 `34b720410ba3180a34e97cfcba3d2147f8228c14`이 있는 팀 저장소 복사본에서는 다음처럼 현재 작업 브랜치를 보존하며 인수 이력을 읽을 수 있다.

```bash
git bundle verify /path/to/DriveMate-20261129.bundle
git fetch /path/to/DriveMate-20261129.bundle refs/heads/work/drivemate-20261129
git log --oneline 34b720410ba3180a34e97cfcba3d2147f8228c14..FETCH_HEAD
```

## 실제 자료를 연결할 때

1. 담당자가 승인한 온비드 원본·정제 CSV·수집/실행 manifest·해시와 기준 모델 번들, 평가 metrics를 비공개 경로로 전달한다. 2,197행 기준본과 2,187행 사이클, 14,867행 후보의 입력을 각각 표시한다. 장기 후보는 파일 가져오기를 완료한 기록이며 최초 수집의 전수성은 미확인이다. [세 자료의 이력](ONBID-MODEL-CANDIDATE-v3.md)

   공통 평가에서는 기준·후보 양쪽의 개발 및 제외 목록에서 사건 ID 또는 차량 그룹이 한 번이라도 겹치면 제외한다. 과거 번들의 지원 여부와 입력 특징은 실제 서비스가 받는 원래 차종 표기로 평가하고 보고서에서는 정규 차종명으로 집계한다. [공통 홀드아웃 비교 기준](ONBID-MODEL.md).

2. `DRIVEMATE_PYTHON`, `DRIVEMATE_MODEL_BUNDLE`, 별도 검증된 `DRIVEMATE_MODEL_SHA256`, `DRIVEMATE_ANALYTICS_REPORT`를 서버에 설정한 뒤 재기동한다. 가격 상주 worker는 첫 요청에 해시를 확인하고 동일 파일 핸들에서 역직렬화한다. 모델 교체는 새 해시와 프로세스 재시작이 한 단위다. 서버 배포의 모델·정책 변경 전에 지원·유보 입력을 다시 확인한다. [국산차 정제·학습·공통 시험 명령](ONBID-MODEL.md)
3. 허용된 프로젝트 문서와 컬렉션을 연결할 때는 원문 해시·권한·포인터를 대조하고 `DRIVEMATE_RAG_COLLECTION`, `DRIVEMATE_KNOWLEDGE_ALLOWED_EMAILS`, 검증용 TLS CA와 `DRIVEMATE_PG_*`를 서버에 설정한다. 실제 하이브리드 질의에는 임베딩 키가 필요하다. 담당자의 기존 허용 계정에서 실제 출처, 허용 밖 계정에서 403, 키 없는 가격 모드에서 템플릿을 확인한다. [인덱스 준비·평가](RAG.md)
4. 기존 PostgreSQL 배포는 관리 작업으로 앱 역할에 맞게 `backend-spring/src/main/resources/schema.sql`을 적용한 뒤 새 서버를 시작한다. 운영 task의 SQL 자동 초기화는 꺼져 있다. 이전 스키마에 유료 회계 테이블이나 선택 차량 열을 생성해야 하는 경우도 이 단계에서 반영한다. 예시는 별도 세션에서 `psql "$APP_SCHEMA_DSN" -v ON_ERROR_STOP=1 -1 -f backend-spring/src/main/resources/schema.sql`이다. 호환 가능한 추가 스키마는 앱 코드 복구 시 보존한다.

## 유료 호출과 가격 계산

가격 계산은 고정 경로의 Python 상주 프로세스를 하나 사용한다. 개인 요청·응답은 서버의 공용 결과 캐시에 축적하지 않는다. 요청 ID가 맞지 않거나 제한 시간·프레임 크기를 초과하면 프로세스를 중지한다. 다음 요청은 새 스트림에서 처리한다. 운영상 문제가 있으면 `DRIVEMATE_RESIDENT_PRICE=false`로 재시작해 기존 단발 경로로 복귀한다.

서버 설정상 실행할 수 없는 요청은 유료 예약 전에 거절한다. 선택한 GPT 가격 설명이 유료 호출 수 또는 동시 실행 한도에 걸리면 앱은 가격 계산을 한 번 실행해 원 금액과 기본 근거를 표시한다. 일반 요청 한도는 이 재시도를 허용하지 않는다.

유료 상담·문서 질의·GPT 설명은 Spring이 UTC 일일 호출 수와 동시 실행 한도를 DB에서 먼저 예약한다. 승인받은 통화 예산이 있으면 전역·사용자·기능별 `*_DAILY_MICROUSD`와 해당 공급자 모델의 입력·출력·임베딩 USD/백만 토큰 단가를 설정한다. 운영자가 모델과 실효 단가 변경을 함께 반영한다. 통화 예산 미설정 시 금액은 `unpriced`이며 호출 수·동시 실행 제한이 적용된다. 제한 명세와 변수는 [.env.example](../.env.example)에 있다. 공급자 사용량이 불명확한 경우 `uncertain`으로 예약을 유지한다. 재시작 중이던 요청도 금액은 보존되며 동시 실행 lease만 만료한다. 집계에는 UTC 날짜·기능·금액·일별 가명만 남기고 질의·결과는 저장하지 않는다.

```sql
SELECT utc_day, feature, status, count(*) AS requests, sum(amount_microusd) AS micro_usd
FROM paid_api_calls GROUP BY utc_day, feature, status ORDER BY utc_day, feature;
```

## 갱신과 AWS 복구

팀의 검증된 원본 페이지와 manifest가 있으면 `cycle_worker.py --bootstrap-history`로 과거 자료를 먼저 비공개 공간에 적재할 수 있다. 원본 해시·사건·개찰 기간을 검증하고 이후 일일 조회까지 성공해야 공개 기준일이 바뀐다. 합성 원본을 사용한 시험에서는 최초 적재, 중복, 빠진 기간, 잘못된 해시와 재시도를 확인했다. [입력 파일·실행·복구 명령](../infra/aws/ECS-CYCLE-SCHEDULE.md).

새벽 03:00 KST에 일일 요청을 넣고 큐에 작업이 있으며 실행 중인 대상이 없을 때 독립 worker를 시작하는 구성을 준비했다. 모델 학습/승격과 RAG 재임베딩은 개별 작업이다. 매시 빈 ECS worker를 시작하던 방식은 이전 운영 기록이다. 기동 창·일일 버전·포인터 복구 명령은 [일일 운영 절차](../infra/aws/ECS-CYCLE-SCHEDULE.md)에 있다.

```bash
python3 infra/aws/replay_daily.py --directory "$(mktemp -d)/fixture-replay"
python3 infra/finops/replay.py --report /tmp/dm-replay.json --trace-csv /tmp/dm-trace.csv
python3 infra/finops/report.py infra/finops/fixtures/usage.json
```

실제 계정에서 배포할 때는 검증된 CI main push release, AWS 역할·리전·쿼터·예산 및 기존 스택/큐 상태가 필요하다. S3 정적 웹의 활성 버전과 ECS API digest의 일치, 직접 제어기 중지·큐 drain, 직전 정상 task revision과 조건부 데이터 포인터 복구는 [정적 웹](STATIC-WEB.md), [제어기](FINOPS.md), [CI/CD](CICD.md)에서 확인한다. 저장소 수준 변수 목록에 `AWS_ROLE_ARN`이 없었고, 기준 main CI에 이어진 배포 실행을 포함한 최근 CD 3건은 모두 건너뛰었다. 조직 SCP의 OIDC 조회 거절은 이전 운영 기록이다. 현재 계정 내부 권한과 청구 내역을 확인할 AWS 자격은 없었다. [GitHub 워크플로 상태](evidence/2026-11-29/workflow-readiness.json). 권한 없는 계정 변경·배포·유료 호출은 수행하지 않았다.


## 추가 자료가 있어야 끝나는 항목

| 남은 항목 | 필요한 입력 | 재개 후 성공 확인 |
| --- | --- | --- |
| 새 국산차 성능, 기존 수치 복원, 후보 승격 판단 | 검증된 원본·정제 CSV와 학습/시험 ID·해시, 기준 및 후보 모델 | 공통 사건·시간 경계·차량 그룹 분리 뒤 전체/지원 MAE·제공률·구간 포함률과 제외 근거를 다시 생성. 승격은 별도 결정 |
| 팀 문서 하이브리드 검색·실제 답변 | 검토된 문서, 서빙 버전과 일치하는 지표, 허용 계정·임베딩 예산 | 새 컬렉션 해시·pgvector 실제 출처·답 없음·기존 평가와 새 평가 각각 확인 |
| 실운영 새벽 갱신·비용·복구 | 승인된 AWS 조회/변경 역할과 예산, 팀 온비드 키, 현재 S3 기준 자료 | 기존 예약 상태 대조, 03시 메시지·한 번의 게시와 06시 기한 관측, 이중 게시 방지, task 수·청구 비교. [운영 명령](../infra/aws/ECS-CYCLE-SCHEDULE.md) |
| Android·실차·외부 연동 | 공개 브랜치에서 GitHub APK 빌드를 실행할 승인 또는 준비된 로컬 Android SDK, 설치 가능한 기기, Hyundai 등의 승인된 사용자 동의·키 | 서명·패키지·URL·권한 확인 후 실제 기기에서 로그인·차량 저장·GPS 시작/중단·알림. [Android 절차](ANDROID-APK.md) |
| 사용자 평가와 발표 원본 | 동의한 참여자 8~12명, 기존 PDF/슬라이드/보고서 원본 | 익명 CSV 집계, 실제 분모와 자유 의견 확인. 발표 원본을 받으면 같은 버전 캡처와 교체 원고로 갱신. [평가 안내](USER-STUDY.md) |

비용 대조는 같은 UTC 일별 구간·통화·태그 범위의 완전한 청구 내역에서만 차액을 출력한다. 하루 원장에 겹치는 기간이나 중복 날짜가 들어오면 차액을 비워 둔다. [대조 규칙과 운영 명령](FINOPS.md).

실제 청구 내역을 읽을 AWS 자격이 이 환경에 없었다. 이전 1 vCPU/3 GiB 구성을 서울 정가로 대입한 24시간 예시에서 가장 큰 확인 가능 항목은 상시 API와 공인 IPv4 약 USD 1.60536이다. 실제 계정에서 가장 비싼 서비스 및 월 절감액은 미확인이다.
