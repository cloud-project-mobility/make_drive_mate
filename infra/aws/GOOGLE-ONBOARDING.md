# Google 로그인용 독립 AWS 환경

기존 AWS 리소스와 다른 CloudFormation 스택, VPC, 데이터베이스, Secret, ECS 서비스와 CloudFront 주소를 사용한다. AWS 계정이나 Organizations 멤버를 생성하지 않는다. 배포 전에 선택된 AWS 계정 ID와 사용자의 의도한 계정을 대조한다. 조직 관리 계정에 연결됐다는 사실만으로 애플리케이션 배포 대상을 추정하지 않는다.

## 구성과 배포 순서

`python infra/aws/google_onboarding_templates.py`로 다음 파일을 생성한다. 기존 `application.json`, `ecs-service.json` 및 그 운영 스택은 변경하지 않는다.

1. `google-onboarding-foundation.json`: 새 VPC, 인터넷 게이트웨이, 사설 서브넷 두 개, 별도 DB 보안 그룹, ECS 클러스터, ECR, 비공개 데이터 버킷, 로그, 비어 있는 애플리케이션·Google Secret. 아직 서버와 DB는 실행하지 않는다.
2. `google-onboarding-database.json`: 첫 스택의 사설 서브넷과 DB 보안 그룹을 받아 새 PostgreSQL 18 DB를 만든다. 암호화된 20GB gp3, `db.t4g.micro`, Single-AZ, 백업 1일, 삭제 보호를 사용한다. 자동 standby 장애 전환은 없다. 리전의 엔진 버전 지원을 다시 확인하고 배포한다.
3. 새 DB에서 일회 초기화 작업으로 `drivemate_app` 역할과 현재 스키마를 준비한다. DB master 자격 증명은 일회 초기화에만 사용한다. API에 master Secret을 전달하거나 일반 기동 시 스키마 초기화를 켜지 않는다. 기존 사용자 DB를 새 환경에 연결하지 않는다.
4. 검증한 코드 이미지와 ML 모델을 새 ECR/S3에 준비한다. 이번 신규 환경은 모델과 지표만 포함하며, 실제 완료된 분석 보고서와 검증된 문서 컬렉션이 없으면 해당 기능은 사용할 수 없음으로 처리한다. 이미지에는 코드만 넣는다. 원본 문서와 기존 사용자의 차량·일정·토큰은 복사하지 않는다. 모델은 SHA256을 검증한다.
5. `google-onboarding-service.json`: 새 기반 스택 출력과 새 DB endpoint, 준비된 Secret ARN, 이미지 digest와 모델 산출물 해시를 받아 실행한다. 별도 Fargate 1 vCPU/3GiB 한 개, private ALB, CloudFront HTTPS를 사용한다. 동일 계정 위치 중계가 메모리 기반이므로 복제본은 하나다. 원래 서비스와 같이 돌면서 비용은 각각 발생한다.
6. 새 CloudFront 주소에 맞춰 Google OAuth callback 및 Kakao JavaScript 허용 도메인을 등록한 뒤 새 task를 시작한다. 웹 export에 들어가는 Kakao JavaScript 키는 공개 앱 식별자이고 OAuth Secret과 분리한다.

서버 task는 명시적 public IP로 외부 HTTPS 요청을 보내며, 인바운드는 private ALB 보안 그룹에서만 허용한다. NAT Gateway는 만들지 않는다. 캘린더·인증 응답을 CDN에 캐시하지 않는다. 온비드 수집용 task·예약 작업은 이 스택에 만들지 않는다.

2026-12-02 AWS Pricing API의 시드니 Linux/x86 단가, 월 730시간 기준으로 Fargate는 약 $47.10, RDS micro $18.25, 20GB gp3 $2.76, ALB 기본 $18.40, task public IPv4 $3.65다. 합계 **약 $90.16/월**에 Secret·S3/ECR·ALB LCU·CloudFront 전송·로그·외부 API·세금이 추가된다. 평균 1 LCU면 약 $5.84가 추가된다. 기존 환경 비용은 별도이고, 크레딧·무료 사용량은 차감하지 않은 계산이다. 기반 스택만 만든 단계에는 DB·Fargate·ALB 시간 요금이 발생하지 않는다. 최종 배포 시 리전과 가격을 다시 확인한다.

## Secret 계약

Google Secret에는 다음 JSON 필드가 모두 있어야 한다. 값과 개인 이메일은 소스·로그·CloudFormation Metadata에 저장하지 않는다.

- `DRIVEMATE_GOOGLE_CLIENT_ID`
- `DRIVEMATE_GOOGLE_CLIENT_SECRET`
- `DRIVEMATE_GOOGLE_REDIRECT_URI`: `https://새주소/api/v1/integrations/google/callback`
- `DRIVEMATE_TOKEN_ENCRYPTION_KEY`: 32바이트 난수를 URL-safe Base64로 인코딩. 토큰 저장 후에는 기존 키를 보존한다.
- `DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS`: Mock 전용으로 허용한 Google 이메일. 서버가 검증한 Google 신원에만 적용된다.

애플리케이션 Secret은 기존 runtime 계약의 `DRIVEMATE_DB_PASSWORD`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `DRIVEMATE_KNOWLEDGE_ALLOWED_EMAILS`를 사용한다. Kakao 서버 키는 `KakaoSecretArn`이 가리키는 Secret의 `DRIVEMATE_KAKAO_REST_KEY`에 둔다. 이 값은 기존 애플리케이션 Secret ARN을 사용할 수도 있다. API task execution role만 해당 Secret을 읽고, Nginx에는 주입하지 않는다.

GitHub Actions에 저장된 Secret 원문은 API로 읽어낼 수 없다. 기존 값을 재발급할 필요는 없지만, 이미 보관한 안전한 원본 또는 범위가 제한된 승인된 GitHub Actions 경로로 새 환경의 Secrets Manager에 전달해야 한다. GitHub에 이름이 존재한다는 사실은 서버에 주입됐다는 뜻이 아니다.

Google OAuth Client를 재사용하되, 새 callback URL은 Google 콘솔에 정확히 등록해야 한다. 이전 환경의 redirect를 지우지 않고 새 주소를 추가한다. OAuth 승인과 실제 일정 조회 전에는 Google 연동 성공으로 표시하지 않는다.

## 검증과 운영 경계

```bash
python -m unittest discover -s infra/aws -p 'test_google_onboarding_templates.py' -v
cfn-lint --regions ap-southeast-2 --template infra/aws/google-onboarding-*.json
```

격리·토큰 주입·네트워크 정책 검사는 실제 CloudFormation 검증과 배포 완료 검사를 대신하지 않는다. 배포 리전에 맞춰 cfn-lint를 실행하고 보안 정책 검사 및 CloudFormation change set을 검토한다. 실제 운영 검증은 Google 신원 검증, 최초 Calendar 동의·일정 조회, 장소 선택과 알림, Mock 허용/비허용 계정 구분, 실제 ML 응답과 GPT 설명을 각각 확인한다.

사용자의 Google 동의는 사용자가 수행한다. 카카오 경로는 주기적인 REST 조회이며 GPS/WebSocket 위치 스트림과 구분한다. Mock 차량은 실제 현대 차량 수신으로 표시하지 않는다. 새 배포가 성공하기 전 기존 서비스·데이터·Secret·예약 작업을 삭제하거나 교체하지 않는다.

The fresh environment defaults to DesiredCount=0 until the database schema and
verified model are ready. DRIVEMATE_KNOWLEDGE_ENABLED=false does not load an old
private document collection; the knowledge endpoint reports unavailable.
DRIVEMATE_ANALYTICS_ENABLED=false permits a verified model-only artifact without
fabricating a completed pipeline report. Existing deployments retain strict
report and knowledge requirements by default. Start with DesiredCount=1 only
after database initialization and runtime secret configuration complete.


Deployment evidence (2026-12-02, AWS deployment complete):

- Target account 229251310712, ap-southeast-2; account display name DriveMate.
- Existing board-study CloudFormation stacks, EC2, CloudFront, S3 and ECR were preserved.
- Foundation drivemate-google-foundation-20261202 completed. First-use ECS service-linked role propagation caused one rollback; all five retained new resources were imported into the replacement stack before the network was added. No orphan copies were created.
- New RDS stack drivemate-google-database-20261202 uses PostgreSQL 18.6/db.t4g.micro; Sydney orderability verified with the RDS API.
- Service drivemate-google-service-20261202 reached UPDATE_COMPLETE with one desired/running task and COMPLETED rollout. It was initially created with zero tasks while database/schema/image checks ran.
- cfn-lint 1.61.0 reports no issues in all three templates. AWS Guard checks pass for applicable private/encrypted RDS and private/encrypted/versioned/TLS-only S3 resources.
- No existing-account resources were imported into the application. The recovery import above covered only resources created by this deployment attempt.
- Google, Kakao and OpenAI secret values were transferred directly to the new Secrets Manager records without logging plaintext. RDS master credentials are restricted to the one-off initializer; the API uses drivemate_app.
- Artifact release contains only the verified model and metrics. There is no copied private document corpus or fabricated completed analytics report.

The one-off schema initializer is `google_bootstrap_database.py`. Run it using a
separate ECS task role that can read exactly the new database and application
secrets. It reads schema.sql from the image JAR, creates the application role,
applies the current schema as that role, and verifies the Google session/binding
columns. Remove the temporary initializer role after a successful task. Never
attach its master-secret permission or bootstrap variables to the API task.


## 실제 배포 결과

- 서비스 주소: https://d3p5p0ti3es5d7.cloudfront.net
- CloudFront: E3JRLPFJORCDT7, Deployed. private ALB와 단일 ECS Fargate task를 연결한다.
- 이미지: google-onboarding-20261202-063028, digest `sha256:cf5ed3f0224da7cb9ed112dc3f5eb4afa6b37d16f83a158c030de20e3108a7df`. ECR 검사 완료, 보고된 취약점 0건.
- `/api/v1/health` HTTP 200: Spring 0.2.0, schema 2, live provider mode, 위치 중계 enabled.
- 일회 DB 초기화 exit 0, Google 로그인 관련 4개 열 검증. 초기화 task definition을 비활성화하고 master Secret 접근용 임시 IAM 역할을 삭제했다.
- 모델의 실제 학습 버전과 이미지의 numpy 1.26.4 / scikit-learn 1.8.0 / scipy 1.17.0 / joblib 1.5.3을 맞췄다. 실제 모델 추론과 버전 경고 없는 호환성을 검증했다.
- 비용 계획은 위의 **기본 약 $90.16/월**에 사용량·외부 API·세금이 추가되는 구조다. 기존 board-study 리소스는 유지했다.

리소스와 해시 증거는 `docs/evidence/google-onboarding/aws-deployment.json`,
외부 공급자 검증은 같은 디렉터리의 `provider-preflight.json`에 기록한다.
Google은 새 callback을 허용하고 잘못된 callback 대조군은 거부하는 것을 확인했다.
Kakao는 새 origin의 JavaScript SDK, REST 장소 조회와 Directions 요청이 HTTP 200이다.
이 검사는 사용자의 실제 Google Calendar 동의·개인 일정 조회를 대신하지 않는다.
개인 Calendar 동의와 실제 휴대전화의 알림/GPS/카카오맵 검증은 별도 확인이 필요하다.
현대 owner 연동은 공급자 등록을 마칠 때까지 비활성 상태이며, Mock 허용 계정은
서버가 검증한 Google 신원으로만 구분한다.
