# DriveMate 계산 자원과 비용 운영

2026-11-29 KST. 공개 집계 재검증은 온비드 원본 확인·모델 학습과 별개의 선택 작업이다. 관리자는 기존에 생성된 사이클의 `summary.json`에 대해 해시, 결과 종류, 승격 상태, 원본·정제·제외 행 수의 합계를 다시 검증할 수 있다. 기존 API는 메모리 세션·위치 중계·개인 결과를 가진 단일 replica로 계속 운영한다. 예약된 새벽 원천 확인은 [일일 사이클 운영 절차](../infra/aws/ECS-CYCLE-SCHEDULE.md)를 따른다.

## 제어 경로

| 단계      | 입력과 결과                                                                                                                                                                                                                                                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 작업 발행 | 전용 SQS에 승인된 집계의 `run_id`, `sha256`만 발행한다. 정상 앱/개인 가격 요청이나 온비드 일일 작업을 이 큐에 중복 계상하지 않는다.                                                                                                                                                                                                        |
| 관측      | 5분 EventBridge → Lambda. 현재 SQS 가시·처리 중 건수, 완료된 5분 유입 합계와 가장 오래된 메시지 나이를 읽는다. CloudWatch 누락 구간은 미상이다. NumberOfMessagesSent는 전용 큐가 받은 발행 건수이며 잘못 발행된 메시지도 포함할 수 있다. SDK 재전달·HTTP 조회·온라인 가격 유보는 분모에 없다. 검증 성공과 DLQ는 별도로 대조한다.           |
| 예측      | 12개 완료 구간과 시간대·주말·최근 추세가 유사한 과거 표본에서 k-NN q90을 구한다. 모델에는 학습 기간·해시를 기록한다. 5분 예측은 선기동 후보, 30분 예측은 평가용이다. 실제 학습 자료가 없는 초기 배포에서는 큐 규칙을 쓴다.                                                                                                                 |
| 용량      | `ceil((유입 jobs/s + 가시 작업/600초) / 0.05 jobs/s/task)`를 계산한다. 큐 나이 600초 이상이면 처리 가능한 범위에서 두 개까지 요청한다. 실제 작업 하나에는 한 worker만 배정한다. PENDING·불확실한 예약도 슬롯을 점유한다.                                                                                                                   |
| 예산      | 서울 시간 기준 시간·일·월별 기동 수와 micro-USD 예산에서 task 비용을 먼저 예약한다. 성공·종료·실패도 이미지 다운로드 시작~STOPPED 시각으로 정산한다. 시간 정보가 없으면 예약을 보수적으로 남긴다. 금액의 기본값은 0이며, 실제 승인을 받기 전에는 유료 worker 기동 수가 0이다.                                                              |
| 실행      | 확정한 task definition revision과 ECR digest를 고정해 standalone `RunTask(count=1)`를 실행한다. 기본 사양은 x86 Linux 0.25 vCPU/0.5 GiB다. IAM에 서비스 수 변경·StopTask 권한이 없다. 대기 중인 작업은 DynamoDB 슬롯과 SQS에서 보전된다.                                                                                                   |
| 완료·축소 | 각 작업이 S3의 제한된 집계 파일을 읽고 조건부 PUT으로 검증 영수증을 쓴 후에만 SQS를 삭제한다. 이미 생성된 영수증에는 같은 작업을 재전달할 수 있다. 마지막 메시지 처리 후 20초 long poll이 비면 자연 종료한다. 컨테이너는 900초 이내에 종료하므로 warm pool의 15분 강제 유휴 비용이 없다.                                                   |
| 오류·복구 | 한 revision에 Lambda reserved concurrency 1. DynamoDB 일관 읽기·조건부 버전·55초 lease를 사용한다. lease 직전 재검사와 SDK 재시도 제한을 결합한다. timeout 후에는 같은 요청 전체와 같은 clientToken으로 15분 이내 재확인한다. 응답 tasks, failures와 DescribeTasks를 확인한다. 더 오래된 불확실한 예약은 수동 대조 때까지 슬롯을 차지한다. |

처리율 0.05, 시작 120초, 큐 목표 600초는 실험 설정이다. 24시간 1개가 필요한 온라인 API와 큐가 비면 0개가 되는 독립 작업을 분리했다. 예측 선기동은 기본 비활성이다. 2주 이상 검토한 실제 유입 집계와 품질·비용 비교가 있어야 `forecast.py`로 운영 후보를 산출할 수 있다. RDS 인스턴스 중지, API scale-to-zero, managed scaling, 가격 모델 교체를 이 제어기에 연결하는 설정은 없다.

선택적 `Capacity=FARGATE_SPOT`은 체크포인트가 영수증과 원래 메시지에 남는 공개 검증 큐에만 적용한다. Spot 배치 거절 또는 ECS SpotInterruption이 관측되고 큐 기한에서 기동 여유 120초를 뺀 시점에 도달하면, 남은 시간·일·월 예산 범위에서 이 대기열이 비워지기 전 일반 Fargate를 한 번 시도한다. Spot 단가·호환성과 재시도를 측정할 때까지 예약은 일반 단가로 계산한다. 배치 실패·재시도 횟수는 시작 상한에 남는다.

## 로컬 확인과 관리자 비용 보고

저장소 루트에서 실행한다. 테스트, replay와 원장 계산은 Python 3.12 표준 라이브러리를 쓴다. AWS CLI/SDK 자격은 원격 조회에만 필요하다.

```bash
python3 -m unittest discover -s infra/finops -p 'test_*.py' -v
python3 infra/finops/replay.py --report /tmp/dm-replay.json --trace-csv /tmp/dm-synthetic.csv
python3 infra/finops/cost.py infra/finops/fixtures/usage.json --csv /tmp/dm-cost.csv
python3 infra/finops/report.py infra/finops/fixtures/usage.json
python3 infra/finops/template.py > /tmp/dm-finops-stack.json
```

[`prices.json`](../infra/finops/prices.json)은 2026-11-29 조회한 서울 공식 정가의 서비스·SKU·단위·효력일·버전별 URL을 기록한다. `usage.json`의 작업 초는 이미지 다운로드부터 종료까지다. 초를 올림하고 최소 60초를 적용한다. 요청 vCPU·메모리, 기본 20GiB 초과 임시 저장소, 공인 IPv4를 합산한다. 비용 종류가 있더라도 사용량이나 단가가 미상이면 전체합은 null이다. 과거 단일 API 사양과 db.t4g.micro Single-AZ, ALB가 하루 내내 켜졌다는 예에서 확인 가능한 소계는 USD 2.74536이다. API와 공인 IPv4가 1.60536, DB 인스턴스가 0.60, ALB 기본료가 0.54다. [사용량 예시](../infra/finops/fixtures/usage.json) · [계산 CSV](../infra/finops/fixtures/cost.csv) · [Fargate 과금](https://aws.amazon.com/fargate/pricing/)

승인된 운영 역할에서만 아래 명령에 실제 식별자를 넣는다. 보고서와 캐시는 비공개 운영 디렉터리에 보관한다. `inventory`는 지정한 ECS 서비스와 task 사양·배치 수, ALB, RDS를 조회한다. `billing`은 태그 Project=DriveMate가 활성화된 해당 연결 계정의 UTC 월초부터 전일까지를 가져온다. 월 1일에는 직전 달 전체를 읽는다. 조회는 UTC 날짜별 최대 3페이지이며 로컬 SQLite에 요청 전에 기록한다. 같은 캐시를 다시 쓰면 당일 완성된 결과를 돌려준다. 계정이 제공한 UnblendedCost와 estimated 표식을 보존한다. Cost Explorer는 페이지당 USD 0.01이며 지연 반영된다. 실행 권한·예산이 있을 때 하루 한 번만 조회한다. [AWS Cost Explorer](https://docs.aws.amazon.com/cost-management/latest/userguide/ce-what-is.html)

```bash
umask 077
python3 infra/finops/aws_snapshot.py inventory --cluster "$CLUSTER_ARN" --service "$API_SERVICE" \
  --balancer-arn "$ALB_ARN" --db-id "$DB_ID" > "$PRIVATE_DIR/inventory.json"
python3 infra/finops/aws_snapshot.py billing --private-cache "$PRIVATE_DIR/billing.sqlite" > "$PRIVATE_DIR/billing.json"
aws dynamodb get-item --region ap-northeast-2 --table-name "$STATE_TABLE" \
  --key '{"id":{"S":"public-aggregate-pool"}}' --consistent-read > "$PRIVATE_DIR/state.json"
python3 infra/finops/report.py "$PRIVATE_DIR/usage.json" --state "$PRIVATE_DIR/state.json" \
  --billing "$PRIVATE_DIR/billing.json" > "$PRIVATE_DIR/report.json"
```

측정한 기간의 `usage.json`에 실제 작업별 초·사양·실패/재시도, 서비스별 사용량과 분모를 채운다. 집계에는 RDS 스토리지·백업, ALB LCU, S3/ECR, 전송·IPv4·관측·컨트롤러·OpenAI 등도 포함한다. 공유 리소스는 동일 기간의 배분 근거와 금액을 별도 보관한다. 청구 차액은 사용량 원장이 완전하고 `billing_comparison`의 scope가 `Project=DriveMate`, timezone이 `UTC`일 때 계산한다. CE의 서비스별 USD 금액이 원장의 시작일을 포함하고 종료일을 제외한 범위와 일치해야 한다. 모든 UTC 날짜는 하루짜리 구간으로 정확히 한 번씩 있어야 하며, 남은 페이지·중복·누락·여러 날에 걸친 구간·통화 불일치가 있으면 차액은 `null`이다. 월말 추정에는 `month`, `complete_month_to_date_days`가 필요하다. 단가가 추가로 필요하면 같은 가격 파일에 검토한 항목을 등록한다. 미분류 청구·전송·공용 비용은 태그만으로 복원할 수 없다.

## 승인된 환경의 shadow 준비

이 저장소 checkout의 컨테이너 빌드에는 `backend/scripts/public_report_worker.py`가 포함된다. 기존 digest의 옛 이미지를 재사용하면 worker 진입점이 없다. 아래 명령은 준비용이다. 기존 스택·데이터와 분리할 이름을 사용하고, 아래 셸 변수를 승인된 값으로 설정한다. `CODE_BUCKET`은 버전 관리가 켜진 비공개 버킷, `CODE_KEY`는 controller ZIP 전용 키다. `WORKER_LOG_GROUP`과 `EXEC_ROLE`은 기존 ECR pull·해당 로그 그룹 쓰기를 허용하는 조합이어야 한다. 지정한 보안 그룹은 외부 ingress를 열지 않고 HTTPS egress가 가능해야 한다. 예시 스택은 SSE-S3 집계 버킷을 전제한다. 고객 관리형 KMS 키를 쓰는 환경은 승인된 해당 키 권한을 검토한다.

```bash
dm_package=$(mktemp -d)
python3 -m pip install -r infra/aws/requirements-aws.txt --target "$dm_package"
cp infra/finops/{controller,cost,forecast,planner}.py infra/finops/{prices,policy}.json "$dm_package/"
(cd "$dm_package" && zip -qr "$PRIVATE_DIR/finops.zip" .)
aws s3api put-object --bucket "$CODE_BUCKET" --key "$CODE_KEY" --body "$PRIVATE_DIR/finops.zip" \
  --query VersionId --output text > "$PRIVATE_DIR/version"
python3 infra/finops/template.py > "$PRIVATE_DIR/finops-stack.json"
aws cloudformation deploy --region ap-northeast-2 --stack-name "$FINOPS_STACK" \
  --template-file "$PRIVATE_DIR/finops-stack.json" --capabilities CAPABILITY_IAM \
  --parameter-overrides ClusterArn="$CLUSTER_ARN" TaskExecutionRoleArn="$EXEC_ROLE" \
  WorkerLogGroupName="$WORKER_LOG_GROUP" WorkerImageDigest="$IMAGE_DIGEST_URI" PrivateBucket="$DATA_BUCKET" \
  CodeBucket="$CODE_BUCKET" CodeKey="$CODE_KEY" CodeVersion="$(cat "$PRIVATE_DIR/version")" \
  Owner="$OWNER" CostCenter="$COST_CENTER" Environment="$ENV_NAME" Subnets="$SUBNET_IDS_CSV" \
  SecurityGroup="$WORKER_SG" Mode=shadow Schedule=DISABLED --no-execute-changeset
```

변경 집합을 검토하고 기존 승인 경로에서 실행한다. 스택 출력에서 Controller·Trigger·WorkQueue·State 이름을 얻는다. Shadow를 관측할 때만 Schedule=ENABLED를 적용한다. 운영 큐에서 닫힌 5분 구간과 출처를 가져오려면 다음 명령을 사용한다. 기간을 최대 5일씩 나눠 단일 지표만 조회한다. 누락 버킷은 0건으로 채우지 않는다.

```bash
python3 infra/finops/aws_snapshot.py arrivals --queue-url "$VERIFY_QUEUE_URL" --days 21 \
  --csv "$PRIVATE_DIR/arrivals.csv" > "$PRIVATE_DIR/arrival-source.json"
python3 infra/finops/forecast.py "$PRIVATE_DIR/arrivals.csv" "$PRIVATE_DIR/forecast-model.json" \
  --source "$PRIVATE_DIR/arrival-source.json"
```

훈련기는 CSV 해시·출처 건수를 대조하고 과거 자료로만 학습한 모델, EWMA, 시간대 q90을 최근 3일의 완전한 창에서 평가한다. 최종 학습 산출물에는 holdout 결과와 전체 자료로 재학습한 모델 해시가 있다. 감수한 `forecast-model.json`을 위 패키지 디렉터리에 복사한 뒤 ZIP 버전을 갱신한다. Lambda는 배포된 모델의 해시, 실제 대상 큐 해시, 5분 예측 시야, 14일 분량의 관측, 학습 종료 후 28일 이내인지 확인한다. 다른 큐에서 온 자료·합성 모델·최근 지표 누락 시 관측 규칙만 집행한다. 카나리는 Mode=canary와 승인된 HourBudgetMicroUsd·DayBudgetMicroUsd·MonthBudgetMicroUsd를 설정하고, 먼저 소량의 알려진 집계 한 개를 넣는다. 예상 비용 예약은 기동 지연 120초와 종료 여유 30초를 사용한다. 네트워크 지연·예외적인 pull 지연·관측·S3 요금까지 보장하는 계정 청구 상한은 아니다. 같은 작업을 재전달해도 검증 영수증은 한 개다.

```bash
python3 -c 'import json,os; print(json.dumps({"run_id":os.environ["RUN_ID"],"sha256":os.environ["SUMMARY_SHA256"]}))' > "$PRIVATE_DIR/job.json"
aws sqs send-message --region ap-northeast-2 --queue-url "$VERIFY_QUEUE_URL" --message-body "file://$PRIVATE_DIR/job.json"
```

## 중지·교체·회복

컨트롤러를 중단할 때 다음 두 명령으로 새 호출을 막는다. 먼저 실행 중인 Lambda가 끝날 때까지 최대 45초와 lease 55초를 확보한다. 기존 worker는 이미 수신한 공개 작업을 완료하고 종료한다. 중단 중 보류된 메시지는 큐에 남고 제어기 상태는 DynamoDB에 보존된다. 월간 예산은 시작 시각의 KST 구간에 배분한다. 실제 청구의 UTC 경계와 따로 대조한다.

```bash
aws events disable-rule --region ap-northeast-2 --name "$CONTROLLER_RULE"
aws lambda put-function-concurrency --region ap-northeast-2 --function-name "$CONTROLLER_FUNCTION" --reserved-concurrent-executions 0
```

배포·수동 유지보수는 이 중지 순서를 공유한다. 포인터·SDK 요청·비용 원장을 비우거나 API 서비스를 재시작할 필요가 없다. unknown 슬롯은 실행일, 원래 clientToken, CloudTrail RunTask 결과, 정확한 ECS task ARN과 STOPPED 과금시각을 대조한다. 15분을 넘긴 불명확한 요청은 자동 재발행하지 않는다. 근거를 확인한 담당자가 쓰기 중단 중에 원래 레코드에 확인된 ARN을 조건부로 복원하거나 거절 증거와 함께 수동 정산한 뒤 재개한다. 변경한 task definition·이미지·가격표·버킷 역할을 점검하고 이전 검증 ZIP 버전/digest, Mode=shadow로 되돌릴 수 있다. concurrency=1로 복구한 후 승인된 스케줄을 켠다. 데모 고정은 DemoUntil의 유닉스 종료 시각을 사용한다. 근거와 주간 비용·대기시간·중복·최근 실패·조치 전후 변화는 Owner가 비공개 보고서에 남긴다.

[실험 결과](FINOPS-EVALUATION.md) · [RunTask 멱등성과 반영 지연](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_RunTask.html) · [DynamoDB 조건부 쓰기](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_PutItem.html)
