# Google 로그인과 서울 AWS 환경

최종 배포 대상은 기존 AWS 계정 `229251310712`(표시 이름 DriveMate)의 **서울 `ap-northeast-2`** 이다. AWS 계정이나 Organizations 멤버를 만들지 않는다. 기존 `board-study`의 리소스는 유지한다. 최초 Sydney 배포에서 만든 전역 CloudFront 주소 `https://d3p5p0ti3es5d7.cloudfront.net`와 배포 ID `E3JRLPFJORCDT7`을 그대로 사용한다. 리전 이전 때문에 Google callback이나 Kakao 허용 도메인을 다시 등록하지 않는다.

## 현재 이전 단계

2026-12-02: 서울 foundation·database·service·cicd 스택 생성 완료. 원본 DB를 동일 snapshot으로 내보내 별도 서울 rehearsal DB에 복원했고 **14개 테이블·27행 전체 SHA 일치**를 검증했다. 최종 실제 DB도 동일하게 전체 SHA 일치를 확인했고, 최종 코드 이미지로 서울 API·Nginx·ALB health를 통과했다. 같은 CloudFront ID/주소의 origin을 서울로 전환해 Deployed 및 공개 health HTTP200을 확인했다. 공개 smoke5개(health·비인증 차단·카탈로그 이미지·Google cookie/PKCE·잘못된 callback)와 최신 웹 번들·비밀 미노출 검증도 통과했다. 서울 OIDC 역할 변수를 활성화했고 사용자 승인 후 Sydney 이전 DB·검증 DB·중복 저장소·빈 네트워크 정리를 완료했다. main `61d67a6`의 전체 CI와 실제 OIDC 자동 배포가 성공했고 새 task `:3`의 API·Nginx HEALTHY 및 공개 HTTP200을 확인했다. 근거는 `seoul-cicd-complete.json`에 기록한다.

- 서울 네트워크: 별도 `10.62.0.0/16` VPC, 사설 ALB/RDS 서브넷 두 개.
- ECS: Fargate Linux/x86, 1 vCPU/3GiB, 평상시 task 한 개. 배포는100/200 롤링으로 잠시 두 개를 허용한다. 메모리 기반 WebSocket 중계 세션은 교체 시 재연결한다.
- DB: PostgreSQL18.6, `db.t4g.micro`, Single-AZ, 암호화20GB gp3, 비공개, TLS 강제, 백업1일·삭제 보호. 자동 standby 장애 전환은 없다.
- ECR: immutable tag, 이미지 digest 고정. 코드/JAR/웹만 포함하고 모델·DB·비밀을 이미지에 넣지 않는다.
- S3: 비공개·암호화·버전 관리·TLS 강제. 검증된 모델과 지표만 배포하며 실제 완료 보고서나 허가된 문서 corpus가 없으면 해당 기능은 사용할 수 없음으로 응답한다.
- task public IPv4 하나는 외부 Google/Kakao/모델 API의 HTTPS egress용이다. 인터넷 인바운드는 허용하지 않고 private ALB 보안 그룹만 접속한다. NAT Gateway나 상시 수집 job을 만들지 않는다.

## 생성과 전환 절차

`python infra/aws/google_onboarding_templates.py` 및 `python infra/aws/google_seoul_templates.py`로 템플릿을 생성한다.

1. `google-onboarding-foundation.json`을 서울에 `NetworkPrefix=10.62`로 생성한다. `google-onboarding-database.json`을 새 private subnet/DB security group에 배포한다. 기존 스택을 재사용하거나 기존 DB를 덮어쓰지 않는다.
2. Google/app Secret을 서울 Secrets Manager에 안전하게 복사한다. **Google token encryption key와 app DB password는 그대로 유지**한다. 기존 모델 ZIP을 새 S3로 복사하고 SHA256을 검증한다.
3. `google-seoul-service.json`을 서울에 배포한다. 처음은 `DesiredCount=0`. 기존 배포와 별개인 ALB/ECS/VPC Origin을 만들고, CloudFront Distribution은 생성하지 않는다.
4. `google_migrate_database.py`를 전용 일회성 ECS task로 실행한다. PG18 `pg_dump`와 행 SHA 검사는 같은 exported repeatable-read snapshot을 사용한다.128MiB 상한, archive SHA, manifest 버전, TLS verify-full과 빈 대상 DB 검사로 범위를 제한한다. 별도 `drivemate_rehearsal` DB에서 먼저 전체 복원·SHA를 검증한다.
5. 최종 이미지가 준비되면 Sydney app 쓰기를 중단한 뒤 최종 export를 실행한다. 새 서울의 빈 `drivemate`에 복원하고 모든 행 SHA를 대조한다. 원본 DB와 암호화 백업은 검증이 끝날 때까지 유지한다. 비어 있지 않은 대상에는 restore를 실행하지 않는다.
6. 최종 digest와 `EnableHyundaiSample=true`, `EnableHyundaiOwner=false`로 서울 task를 시작해 ALB/API health를 확인한다. master Secret을 API task에 전달하지 않는다.
7. 기존 Sydney service 스택에 `google-seoul-edge-switch.json`을 적용한다. Distribution의 논리 ID를 유지하고 서울 ALB/VPC Origin만 연결한다. change set에서 Distribution Replacement=False와 필요한 변경만 확인한다. 인증/Calendar 응답은 캐시하지 않고 쿠키·쿼리·Authorization·Set-Cookie 전달을 유지한다.
8. 같은 HTTPS URL의 실제 기능을 검증한 후 `google-seoul-edge.json`으로 기존 스택을 전역 edge만 남긴다. Sydney의 DriveMate compute/network를 정리하고 최종 암호화 백업을 보존한다. 다른 프로젝트 리소스는 삭제하지 않는다. 임시 migration IAM 역할과 task definition도 제거한다.

새 DB 초기 구축에만 `google_bootstrap_database.py`를 사용할 수 있다. 실제 계정이 존재하는 리전 이전에서는 이를 데이터 이전 대신 실행하지 않는다. API의 `SPRING_SQL_INIT_MODE=never`를 유지하며 master 권한을 일반 서비스에 부여하지 않는다.

## Secret과 공급자 계약

Google Secret 필드:

- `DRIVEMATE_GOOGLE_CLIENT_ID`, `DRIVEMATE_GOOGLE_CLIENT_SECRET`
- `DRIVEMATE_GOOGLE_REDIRECT_URI`: `https://d3p5p0ti3es5d7.cloudfront.net/api/v1/integrations/google/callback`
- `DRIVEMATE_TOKEN_ENCRYPTION_KEY`:32바이트 키의 URL-safe Base64. 이미 저장된 token을 위해 리전 이전에도 보존한다.
- `DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS`: 기존 이름을 유지한 공식 Hyundai Sample 허용 Google 이메일 설정. 값은 source/log/CloudFormation Metadata에 넣지 않는다. 검증된 Google 신원에만 적용하며 같은 이메일의 password 계정은 허용하지 않는다.

App Secret은 `DRIVEMATE_DB_PASSWORD`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `DRIVEMATE_KNOWLEDGE_ALLOWED_EMAILS`, `DRIVEMATE_KAKAO_REST_KEY`, `HYUNDAI_SAMPLE_TOKEN`, `HYUNDAI_SAMPLE_CAR_ID`를 사용한다. 현대 owner ClientID/Secret이 있어도 owner OAuth 설정·검증이 완료되기 전에는 owner 기능을 활성화하지 않는다. Nginx에는 서버 Secret을 주입하지 않는다.

GitHub Secret 원문을 API로 읽을 수는 없다. 기존 project-owned 값은 안전한 원본 또는 범위가 제한된 암호화 Actions 경로로 전달했고, 존재 여부와 실제 서버 설정을 구분해 검증한다. 공개 Kakao JavaScript 키만 웹 export에 포함한다.

Google callback 등록 허용과 잘못된 URI 대조군 거부를 확인했고 실제 사용자 Google 로그인도 성공했다. Kakao JavaScript SDK·장소 REST·Directions가 새 주소에서 정상 응답했다. 공식 Hyundai Sample odometer API도 HTTP200과 payload schema를 확인했다. Sample은 명시적 미리보기/저장으로만 가져오며 모델·연식은 공급자가 반환하지 않아 사용자가 선택한다. 실제 현대 owner 차량 연동 성공으로 표시하지 않는다.

개인 Calendar 동의·일정 조회, 실제 휴대전화 알림·백그라운드 GPS·카카오맵 복귀 동작은 자동 공급자 preflight와 별도로 확인해야 한다. 실제 기기 테스트 전에는 native export/APK 생성만으로 해당 동작을 검증했다고 표시하지 않는다.

## CI/CD와 검증

`google-seoul-cicd.json`의 OIDC role은 `cloud-project-mobility/make_drive_mate`의 **main 브랜치**와 `sts.amazonaws.com` audience만 허용한다. 이 저장소의 GitHub immutable subject 설정에 맞춰 `repo:cloud-project-mobility@341333303/make_drive_mate@1445282042:ref:refs/heads/main`을 exact `StringEquals`로 사용한다. 최초 Actions 인증 거절의 실제 CloudTrail subject와 저장소 API 설정을 대조해 수정했으며 권한을 넓히지 않았다. 근거는 `seoul-oidc-subject-fix.json`에 기록한다. 특정 서울 ECR push/read/scan, 특정 ECS service·task family 갱신, 정확한 task/execution role 두 개의 PassRole만 허용한다. Secrets/S3/DB/CloudFront 읽기나 변경, IAM 변경은 허용하지 않는다. 장기 AWS access key를 저장하지 않는다.

기존 GitHub Actions CI가 테스트된 code-only release artifact를 만들고 deploy workflow가 같은 revision의 immutable 이미지를 빌드·ECR push·ECS rollout한다. bootstrap 완료 전 `AWS_ROLE_ARN`은 비워 자동 배포를 막는다. 서울 URL health와 DB 이전 검증 뒤 역할 변수를 설정하고 main에서 실제 OIDC 배포까지 확인한다.

```bash
python -m unittest discover -s infra/aws -p 'test_google*templates.py' -v
cfn-lint --regions ap-northeast-2 --template infra/aws/google-seoul-service.json infra/aws/google-seoul-cicd.json
cfn-lint --regions ap-southeast-2 --template infra/aws/google-seoul-edge-switch.json infra/aws/google-seoul-edge.json
```

서울 서비스·OIDC·edge 두 템플릿 cfn-lint 검사와10개 템플릿 경계 테스트가 통과했다. 격리·토큰 주입·네트워크 검사는 실제 CloudFormation 완료와 기능 smoke를 대신하지 않는다. AWS Price List API의2026-11-01 유효 서울 단가와730시간 기준으로 Fargate $45.18, RDS compute $18.25+20GB gp3 $2.62, ALB 기본 $16.43, task public IPv4 $3.65, 합계 **기본 약 $86.12/월**이다. LCU·CloudFront·S3/ECR·Secrets·로그·전송·외부 API·세금·RDS 초과 CPU credit·보존 백업 저장 비용은 별도다. 계산 근거는 `docs/evidence/google-onboarding/seoul-cost-estimate.json`에 기록한다. 리전 이전 중에는 양쪽 환경 비용이 잠시 겹친다.

최초 Sydney 배포 이력과 모델/JAR/image hash는 `docs/evidence/google-onboarding/aws-deployment.json`, 외부 공급자 결과는 `provider-preflight.json`, 공식 Sample 결과는 `hyundai-sample-preflight.json`에 기록한다. 최종 서울 배포·이전·정리 증거는 별도 파일로 남겨 최초 이력을 덮어쓰지 않는다.

## 승인 후 정리 완료

사용자가 최종 암호화 snapshot 보관 후 Sydney 이전 DB 및 서울 `drivemate_rehearsal` 정리를 명시적으로 승인했다. 해당 범위로 재검토해 실행했고, 앞선 자동 승인 검토의 보류 사유는 해결됐다. 실제 서울 운영 DB `drivemate`는 유지했으며 `available`, 암호화, 비공개, 삭제 보호 활성 상태를 확인했다. 같은 공개 URL의 health HTTP200도 다시 확인했다.

Sydney의 이전 database·foundation 스택은 삭제 완료했다. 이전 ECS service·ALB·VPC Origin·task subnet/보안 그룹·빈 VPC가 제거됐고, 삭제된 cluster는 `INACTIVE`이며 running/pending task와 active service 모두0이다. 기존 service 스택에는 전역 CloudFront Distribution 하나만 남아 URL을 보존한다. `board-study`와 `board-study-cicd`는 `UPDATE_COMPLETE` 상태를 유지했다.

다음 암호화 manual snapshot 두 개는 `available` 상태로 보관한다.

- `drivemate-sydney-pre-retirement-20261202`
- `drivemate-google-database-20261202-snapshot-database-nx8qg1vvb9ci`

복원 archive·manifest·행 SHA 검증 기록은 서울 비공개 S3의 `migration/20261202/final/`에 보존한다. rehearsal의 동일 백업 기록도 보존하며 실제 검증 DB만 삭제했다. 기존 모델 ZIP의 서울 사본 SHA와 롤백 이미지 digest, App/Google Secret 동일성을 확인한 뒤 Sydney 중복 모델 S3와 ECR을 제거했다. 이전 Secret 두 개는7일 복구 대기로 삭제 예약했다. 이 조치는 외부 Google/Kakao/OpenAI 공급자 key를 폐기하거나 변경하지 않는다.

migration 전용 IAM 역할3개와 cleanup 전용 역할2개, 일회성 task definition3개를 제거했고 임시 ECR 인증 파일도 삭제했다. 남은 DriveMate IAM 역할은 서울 API·execution·CI/CD 역할뿐이다. Sydney에는 보존 snapshot 저장 비용과14일 보존 감사 로그 저장 비용이 남는다. CloudFront는 계속 사용 중인 전역 서비스이며 중복 배포가 아니다. Sydney의 RDS·Fargate·ALB·task public IPv4 상시 비용은 종료됐다. 실제 조회 근거와 삭제/보존 목록은 `docs/evidence/google-onboarding/seoul-retirement.json`에 기록한다.

## 실제 자동 배포 완료

[CI 46863874286](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/46863874286)의 Spring·Python·웹·release 작업이 모두 성공했고, [자동 배포 46864993764](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/46864993764)가 같은 revision `61d67a68382c199a760f16416538f239dfe29b31`을 Docker/ECR로 빌드한 뒤 서울 ECS task `:2`에서 `:3`으로 교체했다. 예상 revision의 rollout `COMPLETED`, running1/pending0, API·Nginx 모두 HEALTHY, 같은 이미지 digest를 확인했다. 공개 health·웹 HTTP200 및 Kakao 공개 키·서버 비밀 미노출 검증도 통과했다.

ECS 응답의 선택 circuit breaker 필드 때문에 발생한 검사 실패는 필수 `enable`·`rollback`이 각각 boolean true인지 검사하도록 수정했다. 실제 AWS 설정은 유지했고 누락·비활성·문자열·정수 값의 배포 차단을 포함한 배포 테스트22개가 통과했다. `ecs-preflight-fix.json`에 원인과 근거를 기록한다.

배포 감사가 끝난 뒤 작업 중 생성한 로컬 plaintext settings 및 임시 RSA bridge key 파일을 삭제했다. 기존 사용자 원본 자격 증명과 AWS/GitHub의 운영 Secret은 유지했다.
