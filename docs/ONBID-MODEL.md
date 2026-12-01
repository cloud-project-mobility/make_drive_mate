# 온비드 공매 가격 모델 실험

`backend/scripts/onbid_model.py`는 정제된 `passenger_clean.csv`로 가격 모델을 비교한다. 온비드 키나 LLM 키를 읽지 않는다. 원천 데이터와 모델 산출물은 Git에서 제외되는 `backend/data/onbid/`에 보관한다.

## 실행

Colab 또는 `backend/requirements-ml.txt`의 고정 버전을 설치한 Python 3.12 분석 환경에서 실행한다. 운영 서버는 Spring이 별도 Python worker를 호출하며, 분석 라이브러리는 해당 Python 환경에 설치한다.

```python
from onbid_model import train, load_bundle, build_evidence, FEATURES

metrics = train("passenger_clean.csv", "model_run", n_estimators=200)
bundle = load_bundle("model_run/model_bundle.joblib")
# 아래 입력은 훈련 행을 복사한 기능 점검용이며 독립 평가가 아니다.
vehicle = bundle["reference_train"].iloc[0][FEATURES].to_dict()
facts = build_evidence(bundle, vehicle, monthly_km=1000,
                       months=(0, 6, 12), monthly_upkeep_krw=150000)
```

```text
python backend/scripts/onbid_model.py train --input backend/data/onbid/RUN/processed/passenger_clean.csv --output-dir backend/data/onbid/RUN/model
python -m unittest discover -s backend/scripts -p test_onbid_model.py
```

출력 폴더가 이미 채워져 있으면 덮어쓰지 않고 중단한다. `joblib` 파일은 코드를 실행할 수 있으므로 직접 만든 신뢰할 수 있는 모델만 로드한다.

## 데이터와 검증

- 목표는 원화 단위 `price_krw`, 종류는 `auction_award`다. 소비자 소매가·딜러 매입가와 혼합하지 않는다.
- 입력은 근사 차령, 주행거리, 배기량, 제조사, 모델, 연료, 차량 분류다. 감정가, 최저입찰가, 낙찰가율, 입찰자 수 등 사후 정보나 소비자가 알기 어려운 공매 정보는 입력에서 제외한다.
- 실제 개찰 날짜의 전체 달력 기간을 60% 훈련, 15% 모델 선택, 10% 오차 보정, 15% 최종 테스트로 나눈다. 동일 물건관리번호가 여러 구간에 걸치면 그 그룹 전체를 제외하고 제외 내역을 저장한다. 날짜만 가진 연식 차령은 정확한 최초등록일 기준 나이가 아니다.
- 각 구간은 최소 80/20/20/20행, 전체 기간은 최소 60일이어야 한다. 이는 코드 실험을 위한 하한이며 실서비스 타당성을 보장하지 않는다. 1,000행·최종 테스트 150행 미달 여부도 기록한다.
- 수치의 중앙값 대체·결측 플래그와 범주의 희귀값 묶기·원핫 변환은 훈련 자료로만 학습한다.
- 전체 중앙값, 제조사·모델·3년 차령 구간 중앙값(5건 미만이면 모델/전체 중앙값), 로그 가격 Extra Trees, 로그 가격 Random Forest를 비교한다. 두 트리 앙상블은 부스팅 모델이 아니다. 선택 기준은 검증 구간 MAE다. 테스트 결과를 보고 모델을 바꾸지 않는다.
- 선택 모델을 훈련 구간에 학습한 그대로 유지한다. 보정 구간 절대오차의 유한 표본 순위값으로 명목 80% 참고 구간을 만든다. 시간에 따른 분포 변화에서는 포함률 보장이 없으므로 최종 테스트의 실제 포함률과 폭을 함께 기록한다.
- 평가 지표는 MAE(원·만원), 중앙 절대오차, RMSE, WAPE, 하위집단 건수다. 표본 30건 미만의 하위집단은 별도 표시한다.
- permutation importance는 검증 구간에서 계산한 모델 전체 의존도다. 한 차량의 가격 하락 원인이나 인과효과로 설명하지 않는다.

## 산출물

`metrics.json`, `subgroup_metrics.json`, `validation_feature_importance.csv`, `test_predictions.csv`, `split_assignments.csv`, `excluded_boundary_groups.csv`, `model_bundle.joblib`를 저장한다. 번들에는 선택 모델, 메타데이터, 훈련 구간의 설명용 차량 특성·가격 참조 행만 들어간다. API 키·차량번호·연락처·원문 제목은 넣지 않는다.

## 설명과 시나리오 계약

`build_evidence()`는 가격·참고 범위·검증 오차·같은 모델의 훈련 건수·유사 공매 3건·조건 변경 시나리오를 반환한다. LLM을 호출하지 않으며 `llm_status=not_called`다. 후속 설명기는 이 값만 근거로 사용해야 한다.

학습에 없는 모델/제조사 조합과 수치 훈련 범위 밖 입력은 가격을 만들지 않고 `status=deferred`로 반환한다. 같은 모델 10건 미만이나 미학습 연료·제조사 범주는 경고한다. 수치 범위는 전체 훈련 분포의 범위이므로 그 안의 모든 조합에 충분한 근거가 있다는 뜻은 아니다.

미래의 차령과 주행거리만 변경한 결과는 **시장 조건을 고정한 조건 비교**다. 나무 모델은 외삽과 매끄러운 장기 추세에 적합하지 않으며, 더 오래·많이 운행한 조건에서 예측 가격이 오를 수도 있다. 그런 경우 계산값을 강제로 내리지 않고 `non_monotonic_scenario_at_month` 경고를 남긴다. 참고 구간도 실제 미래 관측을 이용해 보정한 것이 아니다.

월 보유비는 사용자의 가정이며 자동 정비비 예측이 아니다. `assumed_combined_cost_krw`는 현재 조건 대비 예측값 차이와 월 보유비의 합이며, 대체 교통·다음 차 구매·대출·세금 등을 포함한 완전한 비용 최적화가 아니다.

제품 차별화 후보는 모델 이름 자체보다 ① 실제 공매 사례를 함께 보여주는 근거, ② 사용 조건에 따른 결과 비교, ③ 지원 데이터가 부족할 때 이유를 알려주는 판단 유보다. 경쟁사에 없는 유일한 기능이라고 주장하지 않는다.

## 공식 참고

- [ExtraTreesRegressor](https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.ExtraTreesRegressor.html)
- [RandomForestRegressor](https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.RandomForestRegressor.html)
- [전처리와 데이터 누수](https://scikit-learn.org/stable/common_pitfalls.html)
- [Permutation importance의 해석](https://scikit-learn.org/stable/modules/permutation_importance.html)
- [트리 모델의 외삽 한계](https://scikit-learn.org/stable/modules/tree.html)

## 2026-11-04 로컬 실행 검증

교정된 `onbid-normalized-v2` 승용차 데이터 **2,197행**으로 실행했다. 원본 5,268행에서 폐차·다대 차량·점검용 물건과 검토 대기 기록을 분리한 데이터다. 동일 차량이 시간 경계를 넘는 53개 그룹 122행을 제외해 훈련 839행, 검증 559행, 보정 336행, 최종 시험 341행을 사용했다.

| 모델 | 검증 MAE(만원) |
| --- | ---: |
| 전체 중앙값 | 206.05 |
| 모델·차령 중앙값 | 201.17 |
| Extra Trees(로그 가격) | 168.84 |
| Random Forest(로그 가격, 선택됨) | 153.11 |

선택 모델의 전체 최종 시험 MAE는 **236.15만원**, WAPE 40.70%, RMSE 1,356.00만원, 명목 80% 참고 구간의 실제 포함률은 76.83%였다. 미학습 페라리 등 큰 가격 차이를 가진 차량이 있어 RMSE가 크다. 시험 오차를 낮추기 위해 고가 차량을 삭제하지 않았다.

서비스가 처음부터 사용하던 지원 규칙(미학습 모델·제조사 조합과 수치 범위 이탈 시 유보)을 최종 시험에도 적용하면, 341행 중 262행(76.83%)에 가격을 제공하고 79행을 유보한다. 제공 대상의 조건부 MAE는 134.74만원, WAPE 31.08%, 참고 구간 실제 포함률은 82.06%다. **조건부 성능은 전체 성능을 대신하지 않는다. 제공률과 전체 시험 결과를 함께 보고한다.** 지원 규칙을 최종 시험 결과에 맞춰 튜닝하지 않았다.

최종 산출물 경로는 `backend/data/onbid/model-20261104-v2-validated/`다. 전체·조건부 평가, 시험 행별 유보 사유, 실제 호출 기록이 남아 있다. `model_bundle.joblib`은 약 4.33MB다.

검증 과정에서 선택 입력인 배기량 `NaN`을 허용하지 않던 추론 오류를 고쳤다. 핵심 수치 입력의 불리언은 거절하며, 선택 배기량의 `None`·결측치는 훈련 전용 대체 규칙을 사용한다.

## Spring JSON worker

`backend/scripts/onbid_worker.py`는 요청 한 건을 표준입력으로 받고 표준출력에 JSON 한 건만 반환한다. Python 3.12 환경에 `backend/requirements-ml.txt`를 설치한다. 로컬 격리 환경은 Git에서 제외되는 `backend/data/onbid/.venv-ml/`에 만들었다.

```text
python backend/scripts/onbid_worker.py --model-bundle /server/model/model_bundle.joblib
```

입력 예시:

```json
{
  "vehicle": {
    "make": "현대자동차",
    "model": "쏘나타",
    "fuel": "휘발유",
    "vehicle_category": "승용차",
    "age_years": 7,
    "odometer_km": 100000,
    "engine_cc": 1999
  },
  "monthly_km": 1000,
  "months": [0, 6, 12],
  "monthly_upkeep_krw": 150000,
  "use_llm": false
}
```

- 정상 응답: `{"ok": true, "api_version": "onbid-worker-v1", "evidence": {...}, "explanation": {...}}`와 종료 코드 0. 지원하지 않는 차량도 정상 처리된 판단 유보로 반환한다.
- 잘못된 요청: `{"ok": false, "error": {"code": "INVALID_INPUT", "message": "..."}}`와 종료 코드 2. 잘못된 JSON, 중복 JSON 키, 비유한 수치, 초대형 수치, 미지원 필드, 32KiB 초과 요청을 거절한다.
- 서버 모델·설정 오류: 같은 오류 형식과 종료 코드 3. 원시 예외, 서버 파일 경로, API 응답 본문, 키는 오류 출력에 넣지 않는다.
- 모델 경로는 서버가 지정하는 `--model-bundle` 또는 `DRIVEMATE_MODEL_BUNDLE`이다. 선택적으로 `--model-sha256` 또는 `DRIVEMATE_MODEL_SHA256`으로 무결성을 확인한다. 요청 본문은 파일 경로·모델 ID·외부 URL·키를 지정할 수 없다.
- LLM 요청은 `use_llm=true`와 서버의 `--allow-llm`이 모두 있어야 한다. 키는 서버 환경변수 `OPENAI_API_KEY` 또는 서버 고정 인자 `--env-file`에서 읽는다. 모델은 서버 `OPENAI_MODEL` 설정이며 요청자가 변경하지 못한다.
- LLM 공급자 오류 또는 근거 선택 검증 실패 시 명시적인 템플릿 설명과 `fallback_reason`을 반환한다. `evidence.llm_status`와 `explanation.provider_call`은 호출·토큰 사용 여부를 구분하며 키나 프롬프트는 담지 않는다.
- 프로세스 실행은 셸 문자열 조합이 아닌 고정 인자 배열을 사용하고, 요청 JSON을 stdin으로 전달한 뒤 입력을 닫는다. Spring은 정상·오류 종료 코드를 확인하고 전체 시간 제한을 둔다. LLM 요청 제한 90초를 포함해 프로세스 제한 125초를 권장한다.

2026-11-04 실제 worker 검증에서 템플릿은 3.04초, OpenAI `gpt-6-astra` 근거 선택 호출은 15.15초였다. 두 경우 모두 종료 코드 0, stderr 0바이트, 단일 JSON 응답을 확인했다. 실제 LLM 요청 한 건은 입력 1,253·출력 118·합계 1,371토큰을 사용했고 검증된 카드만 선택했다. 이는 로컬 단일 요청 관측이며 배포 성능 보장은 아니다.

## 재현 및 한계

실행 성공 여부와 최신 성능은 해당 실행의 `metrics.json`, `worker_validation.json`, 테스트 출력으로 확인한다. Colab 샘플 입력을 JSON으로 만들 때 pandas 행은 먼저 `row[FEATURES].to_dict()`로 변환해 NumPy 정수가 남지 않도록 한다. 실제 판매가격의 정확도나 미래 가격 경로는 이 시험으로 검증하지 않았다.

## 2026-11-29 국산 승용 범위와 보유 조건

가격 API는 제조사와 모델명을 함께 대조한다. `backend/scripts/domestic_scope.py`의 표는 서비스가 검토한 차종의 범위다. 차종의 브랜드·모델 계열을 기준으로 하며 개별 차량의 조립 국가, VIN 또는 사고 이력을 추정하지 않는다. 현대·제네시스·기아·르노코리아·한국GM·KG모빌리티의 등재 모델, 이전 회사명, 명시된 별칭만 일치로 취급한다. 제조사 누락, 미등재 차종, 수입 모델, 승용 이외 분류는 유보한다. 승용 분류가 미상이어도 검토한 차종과 실제 학습 조합이 일치해야 한다. 공백과 전각 문자를 정리하고 세대·트림은 임의로 제거하지 않는다. 표에 오른 차종도 실제 학습 표본이 없으면 금액이 없다.

이전 번들은 원래의 학습 범주를 보존한다. 정확히 일치하거나 별칭에서 학습 표기가 하나로 결정되는 경우만 해당 표기로 추론한다. 훈련 전체의 수치 범위와 같은 모델·제조사의 차령·거리 관측 범위를 검사한다. 10건 미만은 경고한다. 이는 사전 정의한 보수적 범위 검사다. 동일 차종의 조합 밀도나 입증된 유보 성능을 뜻하지 않는다. 앞의 전체·조건부 과거 MAE와 제공률은 기존 정책·혼합 자료의 기록이다.

새 국산 후보는 비공개 정제 CSV에서 별도 디렉터리에 만든다. 아래 기본 학습 경로에서 `--domestic-only`를 생략하면 과거 모집단과 유보 평가를 재현할 수 있다. 한국 표기 정규화를 마친 후보 자료에서 고정된 시간순 훈련·검증·보정·시험을 수행하고 `metrics.json`에 국내 자료 포함·제외 수를 기록한다. 공개 저장소에는 실제 CSV와 번들이 없다.

```sh
python backend/scripts/onbid_model.py train --input "$PRIVATE_CLEAN_CSV" --output-dir "$NEW_CANDIDATE_DIR" --domestic-only
python backend/scripts/compare_onbid_models.py --baseline "$BASELINE_DIR" --candidate "$NEW_CANDIDATE_DIR" --holdout "$PRIVATE_HOLDOUT_CSV" --start "$FROZEN_START" --end "$FROZEN_END" --output "$NEW_REPORT_JSON"
```

공통 평가에서 기간을 두 번들의 마지막 개발일 뒤로 사전 고정한다. 각 번들 디렉터리에 `split_assignments.csv`와 `excluded_boundary_groups.csv`가 필요하다. 두 파일과 평가 CSV에 낙찰 사건 ID(`source_record_id`)와 물건 그룹 ID(`vehicle_group_id`)가 모두 있어야 한다. 어느 번들의 명세에서든 사건이나 그룹이 겹치면 두 모델의 평가에서 함께 제외한다. 보고서에는 사건 중복 건수, 그룹 중복 건수, 양쪽 조건을 합쳐 중복 없이 제외한 건수를 기록한다.

국산차를 선별하고 차종별 결과를 묶을 때는 검토한 정규 표기를 쓴다. 두 번들의 가격 계산과 유보 판단에는 원래 입력 표기를 전달해 각 서비스가 실제 학습한 별칭과 해당 표본의 차령·거리 범위를 적용한다. 전체 가격 오차는 유보 적용 전 모형의 수치 출력으로 계산하고, 제공 대상의 조건부 오차·참고범위 포함률·제공률·차종별 표본 수를 따로 기록한다. 평가 파일에 실제 사건을 넣어 실행한 뒤 담당자가 이전 열람 여부를 기록해야 한다. 기존 두 보고서의 MAE 차이는 동일 사건 비교 결과가 아니다. 물건번호만으로 같은 차의 모든 재공매를 연결할 수 없다는 한계가 있다.

기존 요청에 선택 필드 `holding_criteria`를 추가했다. `minimum_hold_months`는 0~24 정수, `target_sale_krw`와 `holding_budget_krw`는 각각 0~10억원 정수다. 생략한 조건에는 제한이 없다. 현재 및 6·12개월을 비교하며 가격 상세에서는 24개월을 추가할 수 있다. 각 시점에서 정수 원 단위의 현재 가격에서 시점 가격을 빼고 월 유지비 × 보유개월을 더한다. 정비·세금 등을 따로 합산하지 않는다. 참고범위 하단의 시점 가격을 대입했을 때 조건을 벗어나면 조건부로 표시한다. 현재 매도 시 추가 보유 부담은 0원이다. 차령·거리 증가에 따라 모형 값이 상승하면 값을 유지하고 그 시점의 제안은 유보한다. 조건을 충족하는 가장 늦은 **비교 시점**을 제안한다. 추천 상태는 `holding_comparison`에, 조건별 결과는 각 `scenarios[].holding`에 있다.

모델 자료의 마지막 개찰일(`data_as_of`), 모델 생성 시각을 포함한 버전, 원본 정제 CSV의 SHA-256, 서버 분석일(KST)을 반환한다. 최근 일일 원천 확인일은 모델 자료 일자와 별도로 집계한다. 비교 사례는 훈련 참조 표본에만 근거하며 비식별 사건 해시 앞 16자로 같은 데이터 버전 안에서 확인할 수 있다. 이 시나리오는 실제 대체 차량 구매·대출·미래 시장 변화까지 포함한 매도 최적화가 아니다.

### 차량과 유지비 입력의 출처

차량 등록에서 선택한 카탈로그 차종 또는 직접 확인한 제조사·모델명·연식·연료를 계정 차량 API와 기기 백업에서 읽을 수 있다. 예전 차량에 세부 정보가 없으면 원래 표시 이름을 보존하고 가능한 범위에서 카탈로그 정보를 제시한다. 가격 입력 화면에서는 이 값을 확인·수정할 수 있다. 서버는 연식을 보낸 경우 한국 시간 기준 분석 연도와의 차이로 근사 차령을 다시 계산한다.

점검 이력에는 항목·날짜·당시 주행거리·메모와 선택적 비용(원)을 저장한다. 점검 기록의 수정·삭제는 해당 차량에만 적용한다. 비용을 모르는 예전 항목은 빈 값으로 유지하며 0원 입력은 무상 점검을 뜻한다. 계정 차량 등록과 별도로 주행·정비·계획은 설정의 수동 백업·복원을 사용한다. 월 유지비는 이용자가 입력한 가정이며 점검 이력을 자동 합산하지 않는다.

두 계정을 한 기기에서 번갈아 사용할 때는 로그인할 서버와 계정에 해당하는 기기 차량·선택·기록을 연다. 처음 로그인한 계정은 기존 기기 상태를 이어받는다. 다른 계정은 자신의 보관본 또는 빈 차량 목록으로 시작한다. 원래 계정으로 돌아오면 이전 기록을 다시 볼 수 있다. 로그아웃한 기기를 오프라인으로 사용할 때에는 마지막 기기 기록을 유지한다. 계정을 바꾸는 동안 진행 중인 주행은 먼저 종료해야 한다. 이전 계정의 출발 알림은 해제하므로 돌아온 뒤 필요한 계획만 다시 켠다. 이 전환은 로컬 저장이며 계정의 서버 백업 복원이나 클라우드 동기화를 수행하지 않는다.

## 단발·상주 가격 worker 로컬 측정

2026-11-29 14:18 KST, Linux·Python 3.12.16에서 동일한 400행 합성 CSV와 65,791바이트 모델 번들을 사용했다. 직렬 5건은 지원 조건, 잘못된 필드, 첫 요청과 같은 조건, 월 주행거리 변경, 미지원 차종 순서였다. 프로세스와 모델 파일을 직접 사용하고 OpenAI와 네트워크 호출은 사용하지 않았다. 앱 캐시·Java HTTP 왕복을 제외한 측정이며, 단발을 먼저 실행했다. 운영 모델 크기·트래픽·AWS 사양을 재현한 시험은 아니다.

| 같은 5건의 합성 요청 | 요청마다 프로세스 | 상주 프로세스 |
|---|---:|---:|
| 기동 수 / 실제 검증·역직렬화 횟수 | 5 / 4 | 1 / 1 |
| 5건 처리 후 종료까지 | 6,706.24 ms | 1,674.80 ms |
| worker CPU 시간 합계 | 6,524.91 ms | 1,646.50 ms |
| worker 1개당 최대 피크 RSS | 159,380 KiB | 158,832 KiB |
| 첫 정상 요청 | 1,638.69 ms | 1,406.44 ms |
| 같은 입력 반복 | 1,668.60 ms | 19.72 ms |
| 월 주행거리 변경 | 1,652.11 ms | 19.37 ms |

잘못된 입력은 load 전 거절되어 단발 모델 적재는 4회였다. 상주 worker의 시작은 첫 요청에서 SHA256을 검사하고 번들을 읽은 뒤 요청 ID와 응답을 돌려주는 방식이다. JSON 본문·오류 코드·결과가 두 모드 모두 동일했고, 미지원 차종은 유보였다. 별도 합성 장애 시험에서 프로세스를 정지해 100ms 대기를 만료시키고 종료·회수한 뒤 새 프로세스·새 요청 ID로 같은 본문을 확인했다. 이 회복 점검 시간은 표에 포함하지 않았다. OS가 반환한 wait4 CPU/RSS이며 JVM·페이지 캐시·상주 유휴 시간은 포함하지 않는다. cgroup v2 경로와 상위 경로에 설정된 명시적 CPU/메모리 상한은 없었다. 첫 시도는 같은 호스트의 메모리 경합 중 60초 제한에 걸려 완료 측정에서 제외했다. 이 한 번의 순차 관측으로 Fargate 사양 절감이나 월청구 변화는 계산하지 않는다. [실행 결과 JSON](evidence/2026-11-29/worker-benchmark.json)

```sh
nice -n 10 python scripts/benchmark-onbid-workers.py --output /tmp/drivemate-worker-benchmark.json
```

고정된 ML 의존성이 있는 Python 3.12에서 실행한다. CLI는 각 native thread 수를 1로 두고 합성 자료와 번들을 임시 폴더에 생성·삭제한다. 화면의 마지막 개인 분석 결과는 로그인 세션·차량 스냅샷에 귀속되고 최대 30분 동안 표시한다. 새 분석은 당시 모델·입력으로 서버에 다시 요청한다.
