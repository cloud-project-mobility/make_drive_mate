# 온비드 일일 갱신과 복구

한국 시간으로 주말을 포함해 매일 03:00에 SQS에 논리 작업 한 건을 넣는다. 03:05, 03:25, 03:45, 04:05, 04:25, 04:45 KST에 작은 Lambda가 큐를 확인한다. 대기 메시지가 있고 진행 중인 메시지·cycle task가 없으면 메시지 한 건을 실제 수신해 존재를 확인한 뒤 정확한 ECS revision 한 개를 기동한다. 큐의 근사 수치만 양수인 경우에는 기동하지 않는다. 확인용 수신은 5초 후 다시 보이며 작업 task가 20초 long poll로 인계받는다. ECS 호출 실패와 결과 불명 타임아웃의 재호출은 같은 창에서 동일한 clientToken을 쓴다. 마지막 시작은 04:45이고 실행 상한은 30분이다. 06:00 게시 목표까지 남은 시간은 기동과 재시도 여유다. 현재 예약은 고정 새벽 정책이다. 온라인 API와 DB 작업을 수행하지 않는 독립 task로 기동한다. 운영 트래픽으로 학습한 시작 시각이나 지연 SLO 측정값은 아직 없다.

이전 배포 기록의 월요일 02:00 요청과 매시 05분 heavy task는 이 템플릿의 배포 전 구성이다. `application.json`의 기존 논리 ID `WeeklyRefresh`와 `ecs-cycle-schedule.json`의 `HourlyPoll`은 스택 업데이트 시 기존 리소스를 제자리에서 바꾸기 위해 유지한다. 새 cron은 각각 `cron(0 18 * * ? *)`, `cron(5,25,45 18,19 * * ? *)` UTC다. 두 스택 모두 기본 DISABLED다. AWS에 이번 변경이 배포되거나 실제 예약으로 실행된 기록은 없다.

## 배포 전후 대조

승인된 AWS 환경에서 아래 명령으로 기존 프로듀서·소비자 규칙의 이름, 상태와 target을 기록한다. 값은 운영자가 CloudFormation stack output 및 실제 리전에서 확인한다. `CYCLE_REVISION`에는 테스트된 새 이미지의 **revision 포함** ARN을 사용한다.

```sh
aws events describe-rule --name "$PRODUCER_RULE"
aws events list-targets-by-rule --rule "$PRODUCER_RULE"
aws events describe-rule --name "$CONSUMER_RULE"
aws events list-targets-by-rule --rule "$CONSUMER_RULE"
aws sqs get-queue-attributes --queue-url "$QUEUE_URL" --attribute-names RedrivePolicy
aws ecs describe-task-definition --task-definition "$CYCLE_REVISION"
```

1. 기존 queue와 RDS를 소유한 stack을 유지한다. 새 queue나 별도 스케줄 stack을 추가하면 기존 예약이 함께 실행될 수 있다. 두 기존 규칙을 먼저 중지하고 대기·처리 중·DLQ 수를 확인한다.
2. 같은 application stack의 change set에 일일 프로듀서, 동일 queue의 redrive 횟수 6만 들어가는지 확인한다. 6은 launcher 확인 수신과 worker 수신 각 1회씩, 최대 약 세 번의 처리 기회에 해당한다. 다른 수신자나 장애가 있으면 처리 시도 수는 달라질 수 있다. 기반 DB·네트워크의 삭제나 교체가 포함되면 그 변경을 적용하지 않는다. 기존 큐의 v1 메시지는 SQS SentTimestamp의 KST 날짜로 이관한다.
3. API·cycle의 새 immutable image를 준비한다. API 역할은 배포 모델, RAG 포인터, 과거 평가 집계, 정확한 daily state 키에만 접근한다. cycle은 앱 자격 증명·모델 ZIP을 내려받지 않는다. S3 CAS를 지원하는 고정 boto3 버전을 이미지에서 확인한다.
4. 기존 consumer stack을 새 템플릿으로 업데이트한다. QueueUrl, QueueArn, 기존 RuleName, 정확한 작업/실행 역할, cluster, task revision, 보안 그룹과 subnet을 전달한다. change set 검토 및 시험 전에는 두 규칙을 비활성 상태로 유지한다. 아래는 **예시 change set 생성** 명령이다. 적용할 때만 최종 플래그를 해제한다.

```sh
aws cloudformation deploy --no-execute-changeset \
  --stack-name "$SCHEDULE_STACK" --template-file infra/aws/ecs-cycle-schedule.json \
  --capabilities CAPABILITY_IAM --parameter-overrides \
  RuleName="$CONSUMER_RULE" EnableSchedule=DISABLED ClusterArn="$CLUSTER_ARN" \
  CycleTaskDefinitionArn="$CYCLE_REVISION" ExecutionRoleArn="$EXEC_ROLE" \
  CycleTaskRoleArn="$CYCLE_ROLE" QueueUrl="$QUEUE_URL" QueueArn="$QUEUE_ARN" \
  TaskSubnetIds="$SUBNET_CSV" TaskSecurityGroupId="$TASK_SG"
```

5. 승인된 시험 업무일에 SQS 전송 → 정확한 task revision → API 호출 수·S3 manifest SHA256 → active 조건부 게시 → SQS 삭제 → API 기준일을 순서대로 확인한다. 두 규칙을 활성화한 뒤 최초 **예약 실행**을 별도로 관측한다. 운영 알림은 기존 CloudWatch FailedInvocations·SQS DLQ·ECS exit code·Lambda Errors를 함께 본다. FailedInvocations만으로 worker 성공을 판단할 수 없다.

## 자료 범위와 비용

기본 첫 실행은 어제까지 7일 범위에서 시작하고 화면에 실제 시작일을 표시한다. 아래 절차에서 역사 자료를 준비하면 다음 조회가 그 종료일 이후의 빈 기간을 메운다. 이후 마지막 성공 기준일 다음 날부터 빠진 기간과 최근 7일 정정 범위의 합집합을 월 경계에서 나눠 조회한다. 매각 결과 중 `0010` 낙찰의 원 단위 `scfbAmt`만 집계에 들어간다. 물건관리번호·공매조건번호·개찰일시를 결합한 사건 키 단위로 대조한다. 모델·연식·주행거리·금액·일괄·폐차 등 기존 정제와 국산 차명 사전을 적용한다. [온비드 목록 API](https://www.data.go.kr/data/15157252/openapi.do)

같은 사건의 `0012`는 명시적 취소다. 기존 낙찰이 새 조회에서 빠지면 유지하고, 준비·진행·개찰 중 또는 유찰로 바뀌어 취소 여부를 확정할 수 없으면 이번 게시를 중지한다. 알 수 없는 상태 코드는 오류다. 이전에 집계한 마지막 낙찰까지 명시적으로 취소된 경우, 비어 있지 않은 정상 응답을 확인한 뒤 0건과 새 확인일을 게시한다. 처음부터 유효한 낙찰이 없거나 원천 응답 전체가 비어 있으면 원천 재확인이 필요하다. 명시적 낙찰 취소 건수는 manifest의 `confirmed_award_cancellations`에서 확인한다. [공식 결과 코드](https://www.data.go.kr/data/15157252/openapi.do)

원본 페이지 바이트, 관측시각, 요청 기간·페이지·행 수·다운로드 바이트·해시는 비공개 S3에 보관한다. 각 외부 호출 **전** 공유 상태에서 횟수를 차감한다. 응답을 받지 못한 호출도 이미 소모한 예산으로 유지하고 업무일당 100회를 넘기지 않는다. 전송 실패에는 SQS가 재시도를 제공한다. 완료 페이지를 보관해 task 교체 후 남은 페이지부터 계속한다. 페이지 총수 불일치·빈 응답·상충 결과를 재조회할 때는 이미 쓴 예산을 유지한다.

페이지와 gzip 압축 사건·정제 결과는 SHA256 키 아래 조건부 생성하고 다시 읽어 검증한다. SHA256에는 정제 코드와 차명 사전의 버전이 반영된다. 자료와 규칙이 같으면 기존 정제·집계를 재사용하고 변경 사건만 재정제한다. 규칙이 바뀌면 나머지 사건도 다시 처리한다. 매일 학습·승격·임베딩을 수행하지 않는다. 모델 후보 평가는 기존 별도 CLI에서 실행한다. 7일 이전 사건의 늦은 정정은 승인된 기간 대조가 필요하다. [모델 후보 평가](../../docs/CYCLE.md)

작업/활성 포인터는 `data/cycles/daily/state.json` 한 건이다. ETag와 조건부 PUT이 claim·호출예산·페이지 checkpoint·게시를 직렬화한다. 모르는 ETag로 완료·잠금 해제·복원하지 않는다. 5분 lease 만료 후 다음 인수자가 새 ETag를 확보한다. SQS visibility는 60초마다 별도로 연장하며 실패하면 게시를 중단한다. manifest에는 이전 성공 manifest SHA256, 원본 페이지, 정제·집계 버전, 행별 주된 제외/전체 제외 사유 집계와 게시시각이 남는다. ACK는 원자적 포인터 교체 뒤에만 한다. API는 상태 중 기준일, 공개 시각, 정제 행 수, 자료 버전만 별도 파일로 투영하며 오류 시 직전 유효 자료를 유지한다. 매 5분 확인하므로 성공 후 최대 약 한 확인 주기의 지연이 가능하다. [S3 조건부 쓰기](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)

## 기존 역사 자료로 시작하기

승인된 원본 `raw/*.json`과 같은 실행의 `manifest.json`, 보관 담당자가 별도 경로로 확인한 manifest SHA-256을 준비한다. `onbid_data.py collect`가 완료한 공식 목록 API 실행 또는 `onbid_data.py import-export`로 만든 검사 완료 실행을 받는다. CSV, 모델, 품질 보고서, 파일명과 해시만 기록한 전달용 목록은 원본을 복원할 수 없다. 입력에는 최대 512페이지·10만행·합계 256 MiB·개별 원본 96 MiB 제한이 있다. [원천 형식과 자료 이력](../../docs/ONBID-DATA.md)

```sh
python3 infra/aws/cycle_worker.py --bootstrap-history "$HISTORY_RUN/manifest.json" \
  --manifest-sha256 "$VERIFIED_HISTORY_MANIFEST_SHA256" --local-history-store "$PRIVATE_REHEARSAL_DIR"
```

이 명령은 로컬 파일만 읽고 비공개 연습 폴더에 원본과 대기 상태를 저장한다. 운영에서는 위에서 정한 AWS 리전·큐·버킷과 승인된 role을 사용할 때 같은 명령에서 `--local-history-store`를 생략한다. 경로·체크섬·원천 주소·스키마·전체 행수·개찰/관측일·기간 연속성과 사건 충돌을 검사한다. API 실행은 필터·페이지 순서·월별 총수까지 대조한다. 연도별 export는 전달받은 파일을 확인한 범위이므로 원 수집의 완전성은 계속 미확인이다. 검증한 원본 및 manifest 바이트는 비공개 객체로 보존한다.

`staged` 직후에는 화면의 기준일과 기존 활성 자료가 유지된다. 다음 비어 있지 않은 정상 일일 조회에서 역사 자료와 최신 자료를 함께 게시한다. 같은 원본을 다시 지정하면 `already_staged` 또는 `already_integrated`가 된다. 이미 운영 중인 경우에는 현 자료보다 더 이른 날짜부터 기간이 끊김 없이 이어지는 원본만 추가한다. 겹치는 사건에는 최근 일일 관측을 우선한다. 소급 원본과 현재 집계 사이에 빠진 날짜가 있으면 빠진 기간까지 포함한 검증된 실행이 필요하다. 예측 모델은 이 경로에서 학습·승격하지 않는다.

대기 중인 자료를 취소하려면 원본의 SHA와 작업 lease를 대조한다. 다음 명령은 확인한 대기 자료만 해제한다. 이미 정상 게시된 경우에는 아래 manifest 복구 절차를 사용한다.

```sh
python3 infra/aws/cycle_worker.py --discard-history-seed "$VERIFIED_HISTORY_MANIFEST_SHA256" \
  --local-history-store "$PRIVATE_REHEARSAL_DIR"
```

## 중지·재개·복구

```sh
aws events disable-rule --name "$CONSUMER_RULE"
aws events disable-rule --name "$PRODUCER_RULE"
aws s3api get-object --bucket "$DRIVEMATE_DATA_BUCKET" --key data/cycles/daily/state.json /tmp/drivemate-daily-state.json
```

규칙 중지는 새 작업의 생성/기동에만 적용한다. 실행 중인 worker를 기다리고 DLQ, 원본·manifest SHA256을 대조한다. 잘못 게시된 버전은 AWS_REGION, DRIVEMATE_CYCLE_QUEUE_URL, DRIVEMATE_DATA_BUCKET를 설정한 승인된 운영 환경에서 아래처럼 직전 검증된 포인터로 되돌린다. 현재 active SHA가 다르거나 유효한 job lease가 남아 있으면 복구 명령은 실패한다. 잘못된 날짜의 재전달은 되돌린 포인터를 재게시할 수 없다. 원인이 해결되면 동일 예약 규칙을 다시 활성화한다. 예산을 초기화하거나 원본·백업을 지우지 않는다.

```sh
python infra/aws/cycle_worker.py --rollback-manifest "$EXPECTED_ACTIVE_MANIFEST_SHA256"
aws events enable-rule --name "$PRODUCER_RULE"
aws events enable-rule --name "$CONSUMER_RULE"
```

## 로컬 검증

```sh
python -m unittest discover -s infra/aws -p 'test_*cycle*.py' -v
python -m unittest discover -s infra/aws -p 'test_daily_history.py' -v
python infra/aws/replay_daily.py --directory "$(mktemp -d)/fixture-replay"
```

2026-11-29 로컬 합성 재생에서 11월 24일 신규 2건, 25일 정정 1건, 26일 취소 1건을 게시했다. 같은 날짜의 재전달에는 원천 추가 호출이 없었다. 27일 빈 응답과 진행 중 상태로 되돌아간 기존 낙찰에는 26일 포인터가 유지됐다. 같은 사건의 명시적 취소를 받은 뒤에는 27일 기준 0건이 게시됐다. [재생 기록](../../docs/evidence/2026-11-29/daily-replay.jsonl)

역사 자료 시험은 합성 원본으로 만든 실제 두 형식의 수집 manifest를 읽었다. 무결성·기간·원천 계약 실패, 이전 시점 가격과 최신 자료의 중복, 원천 실패 후 재개, 경쟁 게시, 복구를 검사했다. 실제 팀 원본과 운영 환경의 처리 시간·S3 복원·AWS 청구·예약 실행은 확인이 남아 있다.
