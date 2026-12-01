# DriveMate 요구사항 대응표

2026-11-29 KST. 공개 저장소 인수 커밋은 `34b720410ba3180a34e97cfcba3d2147f8228c14`, 검증 대상 코드 커밋은 `9e5b6ab14c2731f9dd0c4f1fa96e08ec8213e418`이다. 원본 PDF·PPTX가 제공되지 않아 발표 쪽수는 첨부 계획서의 설명을 따랐다. 로컬·원격 관측의 실행 시점과 사용한 소스는 각 증거에 표시한다. [인수·검증 기록](FINAL-STATUS.md)

## 발표 1~16쪽

| 발표 쪽 | 구현과 바뀐 점 | 확인 범위와 남은 증거 |
| --- | --- | --- |
| 1 서비스 | DriveMate, 취뽀즈, 경희대학교 클라우드컴퓨팅. “숫자 하나보다, 믿을 수 있는 근거”. [발표 교체 원고](PRESENTATION.md) | 표지 원본의 렌더·서체는 대조 대기 |
| 2 피벗과 보존 | 제조사 권한과 기존 일정 앱의 중복에서 공매 의사결정으로 전환. `src/domain`, `src/screens`에 정비 비용·기록, 이동 계획, 포그라운드 주행 유지 | 로컬 저장과 계정별 수동 백업. 실폰 GPS·알림은 기기 필요 |
| 3 문제·페르소나 | 32세 직장인의 2023 아반떼 교체 가정. [참여자 안내와 기록지](USER-STUDY.md) | 실제 참여 0명. 가설·자동 시험·참여자 관찰을 분리 |
| 4 계산·설명·비교 | Spring → Python 가격 모델 → 보유 조건 → 검증된 근거 ID. [모델 계약](ONBID-MODEL.md) | 합성 학습 번들로 코드 확인. 공식 성능은 실제 자료가 필요 |
| 5 흐름과 유보 | 로그인, 내 차, 월 사용량/유지비, 0·6·12개월, 근거. `useAuctionValuation`, `HoldingComparison`, `holding_comparison.py` | 국산 차명·제조사·표본·범위가 맞아야 숫자를 표시. 모델 부재는 준비 오류 |
| 6 수집·정제 | `onbid_data.py`, `onbid_daily.py`, `domestic_scope.py`. 이전 자료 2,197행 / 별개 API 사이클 2,187행 / 장기 내보내기 14,867행. [자료 이력](ONBID-DATA.md) | 새벽 증분의 정정·취소·재전달을 합성 사건으로 검증. 실제 행·제외 사유 재산출에는 원자료 필요 |
| 7 모델과 지표 | `onbid_model.py`, `compare_onbid_models.py`. 훈련·선택·보정·시험 분리, 시간 경계를 넘은 차량 그룹 제외 | 기존 전체 341건 MAE 236.15만원, 제공 262건 MAE 134.74만원, 유보 79건, 제공률 76.83%. 새 국산차 평가 대기. [기존 결과](ONBID-MODEL.md) |
| 8 GPT 설명 | `onbid_explain.py`, `onbid_worker.py`. 가격은 모델이 계산. 근거 ID·필수 주의점 검증, 실패 시 템플릿 사용 | 키 없는 회귀 시험. 이번 프로젝트 계정의 실제 생성·사용량 대조 대기 |
| 9 RAG | `document_rag.py`, Spring `KnowledgeController`. BM25·벡터·RRF, 인용, 계정별 접근, 변경 청크 캐시. [문서와 평가](RAG.md) | 공개 자료 BM25 실험과 합성 pgvector 시험에서 실행한 검색 경로를 구별한다. 6문서/83청크·Recall@3 0.90과 생성 사전판정 8/10은 과거 다른 시험. [공개 자료 검색 결과](evidence/2026-11-29/public-rag-bm25.json) · [PostgreSQL 통합 결과](evidence/2026-11-29/postgres-smoke.json) |
| 10 구성요소 | Expo UI, Spring 계정·차량·권한, Python 분석, PostgreSQL/pgvector, 외부 온비드·지도·상담 공급자. [현재 구조](ARCHITECTURE.md) | 외부 공급자 권한별로 확인. 현대 샘플 API가 실차 소유자 동의를 대신할 수 없음 |
| 11 시연 | UI 03 네 탭, 계정 자료실, 별도 예시와 실제 API. [시연 대본](PRESENTATION.md) | 임시 H2에서 로컬 웹·API 시작, 프록시 상태 확인, 종료 신호 뒤 두 프로세스와 임시 DB 정리를 검증. 실기기 점검 대기. [로컬 스택 실행 기록](evidence/2026-11-29/local-stack.json) |
| 12 AWS | 초기 RDS 실패/백업 보존 → 임시 EC2 → CloudFront·ALB·단일 ECS + 독립 task 경로. 선택적 비공개 S3 정적 웹. [운영 기록](../infra/aws/DEPLOYMENT-STATUS.md) | 기존 공개 HTTPS 관측 가능. 계정 내부의 현재 RDS·task revision·예약·청구 조회는 자격 필요 |
| 13 CI/CD·복구 | 성공한 같은 main push CI의 웹/JAR/Python·해시, ECS digest·직전 정상 revision 복구. [배포 가이드](CICD.md) | 새 변경은 로컬에서 검증했다. 시작 커밋의 11월 25일 원격 CI는 성공했다. 새 변경의 원격 CI·OIDC 배포는 미실행. [로컬 검증 범위](FINAL-STATUS.md) · [시작 커밋 CI](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/45563298780) |
| 14 마무리·평가 | [8~12명 평가 입력 양식](user-study/responses-template.csv)과 집계기, [실행 상태](FINAL-STATUS.md) | 동의한 실제 응답과 기기 검증 대기 |
| 15 결론 | 실제 낙찰로 계산하고, 유사 사례로 설명하며 근거가 부족하면 유보. 시나리오에 거리·기간·유지비 가정을 표시 | 6·12개월 후 실현 매도가 정확도 검증은 장기 관찰 필요 |
| 16 출처·한계 | 온비드 사건과 단위, 자동차365 참고, 제조사 자료와 적용 범위. [자료 검토 기록](RAG-SOURCE-REVIEW.md) | 소비자 중고차 시세·딜러 견적·세무 기준가의 별도 의미와 자료별 유효일 유지 |

## 실행 계획 0~24절

| 계획 절 | 구현과 검증 근거 | 확인 범위 |
| --- | --- | --- |
| 0 목표·판정 / 1 저장소 인수 | 공개 main 인수 커밋, 작업 브랜치, 검증 소스와 과거 운영 기록을 대조했다. [인수 기록](FINAL-STATUS.md) | 실제 공개 URL의 응답, 로컬 실행, 합성 자료 실험은 각각의 환경에서 관측한 결과다. |
| 2 실행 환경 재현 | Expo 57·Spring/Java 17·Python 3.12 의존성과 로컬 시작·상태·종료 절차를 정리했다. [실행 절차](../README.md) · [시작·종료 관측](evidence/2026-11-29/local-stack.json) · [재시작 관측](evidence/2026-11-29/preview-restart.json) | 키 없는 로컬 Spring과 웹 프록시를 사용했다. |
| 3 핵심 흐름 / 4 계정·차량 저장 | 예시 아반떼의 교체 조건 비교를 시연한다. PostgreSQL에서 동시 4대 등록이 200/200/200/409였고 재시작 뒤 3대를 조회했다. [시연 대본](PRESENTATION.md) · [저장·격리 검증](evidence/2026-11-29/postgres-smoke.json) | 차량 저장은 계정 API를 사용한다. 기기의 정비·주행·이동 계획은 사용자가 백업·복원한다. |
| 5 정비·이동·주행 / 6 외부 연동 | 정비 비용과 이력, 이동 계획, 차량에 귀속되는 주행 종료를 브라우저로 시험했다. 지도·날씨·캘린더·현대 연동의 인증과 대체 입력 경로를 기록했다. [로컬 시험](evidence/2026-11-29/local-tests.json) · [공급자별 확인 상태](INTEGRATION.md) | 실제 GPS·알림은 실기기가 필요하다. 현대 실차에는 승인된 앱과 소유자 동의가 필요하다. |
| 7 원본 이력 / 8 국산 승용 정제 | `onbid_history.py`가 원천 파일·manifest 해시와 행을 확인한 뒤 일일 작업의 기준 자료를 준비한다. `domestic_scope.py`가 국내 제조사·승용 범위를 판정한다. [세 자료의 이력](ONBID-MODEL-CANDIDATE-v3.md) · [일일 재생](evidence/2026-11-29/daily-replay.jsonl) | 2,197행 기준본·2,187행 API 사이클·14,867행 장기 후보는 서로 다른 자료다. 원자료별 국산차 수와 제외 내역의 새 실측에는 해당 비공개 원본이 필요하다. |
| 9 모델 재평가 / 10 유보·참고 구간 | 기준·후보가 함께 쓸 시험 기간을 고정하고 양쪽 개발·제외 자료와 겹친 사건·차량 그룹을 시험에서 뺀다. 표본·입력 범위에 따라 가격 제공 여부를 정한다. [학습·공통평가 계약](ONBID-MODEL.md) | 과거 MAE·제공률은 위 발표 7쪽 값이다. 이번 실행의 수입차 유보와 국산차 지원 응답은 합성 모델로 확인했다. [통합 결과](evidence/2026-11-29/postgres-smoke.json) |
| 11 보유 조건 / 12 API 계약 | 월 주행거리·유지비·최소 보유기간·목표가를 0·6·12개월 조건에 적용한다. Spring 입력, Python 결과, 웹 응답 검증기가 원 단위 금액과 지원·유보 상태를 검사한다. [가격·비교 계약](ONBID-MODEL.md) · [실행 모델 측정](evidence/2026-11-29/worker-benchmark.json) | 현재 조건의 시나리오 비교다. 6·12개월 후 실제 매도가 정확도는 장기 관측이 필요하다. |
| 13 낙찰 근거·GPT / 14 문서 검색 | 가격은 ML이 산출하고 설명은 검증된 근거 ID를 사용한다. 선택 설명을 사용할 수 없으면 기본 설명을 제공한다. 자료실은 허용 계정과 출처를 확인한다. [모델 계약](ONBID-MODEL.md) · [RAG 계약](RAG.md) | 공개 4문서·6청크에서 개발자 질문 4개의 BM25 첫 결과가 허용 정답에 들었다. pgvector 적재·검색은 합성 자료로 시험했다. [공개 검색](evidence/2026-11-29/public-rag-bm25.json) · [DB 실행](evidence/2026-11-29/postgres-smoke.json) |
| 15 화면·분석 과정 / 16 DB 통합 | 홈과 분석 화면을 360·1440px로 캡처했다. PostgreSQL 17.5와 pgvector 0.8.1에서 TLS 인증, 차량 저장과 검색을 확인했다. [시연 화면 검증](evidence/2026-11-29/presentation.json) · [DB 관측](evidence/2026-11-29/postgres-smoke.json) | 발표 화면에는 예시 차량과 합성 시나리오가 표시된다. DB 기록에는 검증에 쓴 버전과 데이터 종류가 들어 있다. |
| 17 새벽 일일 갱신 / 18 AWS 운영 | 03:00 KST 일일 요청과 큐에 따른 독립 task 기동을 구성했다. 정정·취소·빈 응답·재전달의 게시 결과를 재생했다. 기존 공개 HTTPS 경로의 상태도 조회했다. [재생 이벤트](evidence/2026-11-29/daily-replay.jsonl) · [공개 URL 관측](evidence/2026-11-29/public-health.json) | 실제 예약 발화·06시 기한, 현재 AWS 내부 자원과 새 버전 적용은 담당 계정에서 확인해야 한다. |
| 19 CI/CD·복구 / 20 통합 시험 | 로컬 릴리스 파일과 SHA-256을 확인하고 동일한 입력으로 linux/amd64 OCI 이미지를 빌드했다. 이미지 8개 레이어의 해시와 정적 웹 배포 대상 키를 확인했다. [컨테이너 검증](evidence/2026-11-29/oci-image.json). 최종 웹 번들에서 WCAG 자동 검사 21회와 키보드 홈 진입을 통과했다. [릴리스 검사](evidence/2026-11-29/release-verification.json) · [브라우저 등 검사별 버전·결과](evidence/2026-11-29/local-tests.json) · [접근성 검사](evidence/2026-11-29/accessibility.json) | 원격 CI와 AWS 배포·복구 실행은 로컬 결과와 별도로 확인해야 한다. Android prebuild·Hermes 검증 범위와 APK 설치 조건은 [Android 기록](ANDROID-APK.md)에 있다. |
| 21 사용자 평가 / 22 발표·보고서 | 동의·익명 입력 양식·집계기를 준비했다. 발표 교체본은 PDF 16쪽, 편집 가능한 슬라이드 16장과 발표 노트로 구성했다. [8~12명 평가 절차](USER-STUDY.md) · [발표 파일 검증](evidence/2026-11-29/presentation.json) | 실제 응답은 0명이다. 최종 웹에서 캡처한 네 이미지는 발표 자료에 사용한 원본과 바이트 단위로 일치했다. |
| 23 작업 의존 관계 / 24 인수 판정 | 코드 버전·실행 파일·검사 결과를 연결하고 승인 자료를 받은 뒤 재개할 순서를 기록했다. [인수 기록과 재개 절차](FINAL-STATUS.md) · [릴리스 식별 정보](evidence/2026-11-29/release-verification.json) | 운영 모델과 공식 원천, AWS 운영 역할, 외부 공급자, 참여자·실기기가 필요한 검증은 아래 조건을 따른다. |

## FinOps 추가 범위

| 계획 절 | 코드·운영 문서 | 평가 상태 |
| --- | --- | --- |
| 25–28, 39–40, 42–44 | [원장·예산·소유권·장애 대응](FINOPS.md), [같은 부하의 비용·품질 비교](FINOPS-EVALUATION.md) | 같은 합성 부하에서 규칙·예측 모두 277건 완료, p95 대기 440초. 3일 추정 부분합은 USD 0.06213563·0.06456032로 예측 선기동은 기본 비활성이다. 실제 순절감과 ARM·Spot 완료 비용은 계정 관측이 필요하다. |
| 17, 29–31 | [03시 일일 갱신과 조건부 복구](../infra/aws/ECS-CYCLE-SCHEDULE.md) | 코드 예약과 로컬 재생. 실제 예약 발화·06시 게시 기한 준수 대기. [일일 재생 이벤트](evidence/2026-11-29/daily-replay.jsonl) |
| 32 | [정적 웹 분리](STATIC-WEB.md), `infra/aws/static_web.py` | CloudFront 비공개 웹 origin, 인증 API 캐시 비활성, 동일 release 준비. 원격 전환 전 |
| 33–34 | `ResidentPriceWorker.java`, `onbid_worker.py`, DB pool과 한정된 스레드 | 같은 합성 요청 5개로 단발·상주 출력, 로딩 횟수, 경과 시간, CPU와 최대 RSS를 비교했다. Fargate 실측은 대기. [로컬 worker 측정값](evidence/2026-11-29/worker-benchmark.json) |
| 35–38, 45–46 | `infra/finops/{forecast,planner,controller,replay}.py`, [운영 명령](FINOPS.md) | 로컬 FinOps 검사 19건에서 규칙·예측·예산·실행 상태와 UTC 일별 청구 구간 대조를 확인했다. 단일 API를 유지하고 관리형 오토스케일링 정책을 생성하지 않는다. [시험·재생 방법](FINOPS-EVALUATION.md) |
| 41 | `PaidApiBudget.java`, `document_rag.py`, [실행 및 회계 설정](FINAL-STATUS.md) | 예약·정산·동시성·재사용 가능한 임베딩. 공급자 과금 불명 시 보수적 예약 유지 |

## 외부 검증을 재개할 조건

- 데이터·모델 담당자는 세 자료의 승인된 CSV, manifest·해시, 기준·후보 모델과 분할 기록을 제공한다. 같은 시험 사건의 MAE·제공률을 다시 산출한 뒤 승격 여부를 검토한다. 문서 검색은 승인된 본문·컬렉션·허용 계정과 임베딩 예산이 필요하다. [원자료와 모델](ONBID-MODEL.md) · [문서 검토](RAG-SOURCE-REVIEW.md)
- 운영 담당자는 현재 스택과 예산, 온비드 키, 배포·조회 역할을 확인한다. 같은 릴리스의 원격 CI와 AWS 적용, 03시 갱신의 06시 기한, 큐 복구, 같은 날짜의 서비스별 청구액을 관측한다. [일일 운영](../infra/aws/ECS-CYCLE-SCHEDULE.md) · [배포 복구](CICD.md) · [비용 대조](FINOPS.md)
- 기기 검증에는 JDK 21·Android SDK 36 및 빌드 도구, 서명된 APK와 설치 기기가 필요하다. 실제 사용자 평가는 동의한 8~12명의 응답을 받아 집계한다. 기존 발표본과 서체·편집을 대조하려면 원본 PDF/PPTX도 필요하다. [Android 검증](ANDROID-APK.md) · [평가 양식](USER-STUDY.md)
