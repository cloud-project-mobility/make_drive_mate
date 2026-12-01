# 반복 데이터 분석 사이클

`backend/scripts/onbid_pipeline.py`는 **수집 → 원본 저장 → 전처리 → 모델 비교·평가 → 집계·시각화**를 한 번 실행하는 CLI다. 같은 명령을 수동으로 다시 실행하거나, 서버 스케줄러에서 호출할 수 있다. 스케줄을 등록하거나 새 모델을 운영 모델로 자동 교체하지 않는다.

## 실행

Python 3.12에 `backend/requirements-ml.txt`를 설치한 환경을 사용한다. 로컬 검증 환경은 `backend/data/onbid/.venv-ml/bin/python`이다.

```text
python backend/scripts/onbid_pipeline.py --reuse-run backend/data/onbid/run-20261104-annual
python backend/scripts/onbid_pipeline.py --start 2025-11-04 --end 2026-11-03 --max-calls 100
```

- `--reuse-run`은 기존 수집 폴더의 `manifest.json`과 허용된 원본 페이지만 체크섬 검증 후 복사한다. API를 호출하지 않는다. 기존 원본·정제·모델을 덮어쓰지 않는다.
- 신규 수집은 `.env.onbid.local`의 키를 사용한다. 필요하면 서버가 고정한 `--env` 파일 경로를 사용한다. 종료일은 한국 시간 기준 오늘 이전이어야 한다.
- 호출 예산은 `--max-calls` 1~100회이며 재시도도 포함한다. 예산 초과 또는 API 오류는 실패로 기록한다. 빈 데이터로 조용히 대체하지 않는다.
- 전체 실행의 기본 출력은 `backend/data/onbid/pipeline/`이며 `--output-root`로 바꿀 수 있다. 반복 실행마다 새 run ID를 만든다.

## 파일과 상태

```text
pipeline/
  latest.json                 # 최신 성공 실행의 안전한 집계 결과
  latest-attempt.json          # 최근 시도의 성공/실패 상태
  history.jsonl               # 실행 이력
  runs/<run-id>/
    manifest.json             # 단계별 상태·시각·코드 SHA256
    data/manifest.json        # 수집 조건과 원본 SHA256
    data/raw/                 # 원본 응답
    data/processed/           # 정제 CSV·제외 CSV·품질 요약
    model/                    # 후보 모델·분할·전체/조건부 평가
    summary.json              # 공개 가능한 집계 JSON
    report.html               # 외부 라이브러리 없이 열리는 독립 보고서
    charts/*.svg              # 재사용 가능한 개별 차트
```

수집·원본 재사용, 전처리, 학습·평가, 집계, 시각화의 각 단계가 시작/완료/실패로 기록된다. 실패한 실행 폴더를 보존하고 `latest-attempt.json`과 `history.jsonl`에 실패 유형을 남긴다. API 키나 원시 예외 메시지는 기록하지 않는다. **실패한 실행이 `latest.json`의 마지막 성공 결과를 덮어쓰지 않는다.**

중복 실행은 `.cycle.lock`으로 거절한다. 프로세스가 강제로 종료되어 잠금이 남았다면 파일에 기록된 PID가 종료되었는지 확인한 뒤 관리자가 잠금을 제거한다. 성공한 실행 기록과 보고서는 분석 이력이며, 오래된 원본을 자동 삭제하지 않는다.

## 분석·시각화

원본/승용 범주/정제 건수, 결측률, 가격 분포, 차종별 건수, 개찰 월별 건수, 모델별 검증 MAE, 최종 시험 오차 분포를 HTML과 SVG로 만든다. 표·차트에는 원문 물건명, 물건관리번호, 차량번호, 연락처, 키를 넣지 않는다. 차종 문자열도 HTML escape와 차량번호 패턴 제거를 거친다.

모델 선택은 검증 구간 MAE로 하고 보정·최종 시험은 분리한다. 같은 차량 그룹이 시간 경계에 걸치면 제외한다. 미학습 모델·제조사 조합과 학습 수치 범위 밖 입력은 서비스에서 유보하므로, **전체 시험 성능과 가격 제공 대상의 조건부 성능·제공률을 함께 기록**한다. 고가 차량의 큰 오차를 숨기기 위해 가격을 잘라내지 않는다.

현재 검증된 2,197행 실행의 중요 기준은 Random Forest, 전체 최종 시험 341행 MAE 236.15만원, 가격 제공 대상 262행 MAE 134.74만원·제공률 76.83%다. 재실행으로 새 데이터가 들어오면 표본과 결과가 달라질 수 있다. 과거 값과 단순 비교해 성능 개선을 단정하지 않는다.

## 프런트 조회 계약

Spring의 인증된 `GET /api/v1/analytics/latest`는 서버가 지정한 `DRIVEMATE_ANALYTICS_REPORT` 파일을 읽는다. 기본 파일은 `pipeline/latest.json`이다. 응답은 다음 집계 구조이며 로컬 절대 경로와 개별 차량 ID를 포함하지 않는다.

```text
schema_version, run_id, status, generated_at, price_kind, production_promoted
source: mode, date_start, date_end, api_calls_this_run, original_collection_calls,
        source_format, complete_scope, upstream_collection_verified
quality: raw_rows, passenger_rows, clean_rows, excluded_rows,
         usable_percent_of_passenger, missing_rates, exclusion_reason_counts,
         exact_duplicate_rows, repeated_vehicle_groups
model: selected_model, validation_scores, test_metrics,
       service_support_audit, split_counts, source_sha256
charts: price_histogram, top_models, monthly_counts, category_counts,
        model_comparison, absolute_error_histogram
reports: html, svg
review_required
```

차트 행은 `{label, count}`이며 `model_comparison`만 `{label, mae_manwon}`이다. `reports`는 저장 루트 기준 상대 경로다. API가 원본 파일이나 모델 파일을 임의 경로로 읽도록 허용하는 경로가 아니다.

`onbid-export-v1` 파일을 가져온 실행은 `complete_scope=local_import`, `upstream_collection_verified=false`를 유지한다. 이번 파일 가져오기·재분석의 API 호출은 0회지만 원수집 호출 횟수는 미확인이므로 `original_collection_calls=null`로 표시한다. 이를 숫자 0으로 대체하지 않는다. 기존 직접 수집 자료의 알려진 호출 횟수는 숫자로 유지하며, 화면과 HTML 보고서 모두 최초 수집의 완전성 미검증 상태를 구분한다.

## 운영 모델 승격

모든 성공 응답은 `production_promoted=false`다. 실행 완료와 모델 평가 통과·사용 승인은 다르다. 새 후보를 운영에 반영하려면 데이터 단위, 표본 수, 전체·하위집단 오차, 제공률, 불확실성 구간, 실제 판매가격과의 차이를 별도로 검토하고 명시적으로 모델 경로를 변경한다. 이 사이클은 OpenAI 호출을 하지 않으며 LLM 비용을 발생시키지 않는다.

## 일일 갱신과 모델 후보 평가

운영용 일일 정보 갱신은 `backend/scripts/onbid_daily.py`가 담당한다. 원본·정제·집계 변경을 검증한 뒤 S3의 활성 포인터를 조건부 게시한다. 인증된 `GET /api/v1/analytics/freshness`는 이 자료의 개찰일 범위, 게시 시각, 자료 버전, 정제 건수, 06:00 KST 기한 지연 여부를 읽는다. 모델·RAG는 일일 수집 경로와 독립적으로 승인 및 배포한다.

위의 `onbid_pipeline.py`와 `/analytics/latest`는 기존 모델 후보 평가와 이력 조회용으로 유지한다. 두 엔드포인트의 데이터 범위와 기준일이 다를 수 있다. 03:00 KST 새벽 예약, queue 확인, 실패 재개, 권한, 롤백 명령 및 로컬 재생 증거는 운영 문서에 있다. [일일 배치 운영 문서](../infra/aws/ECS-CYCLE-SCHEDULE.md)
