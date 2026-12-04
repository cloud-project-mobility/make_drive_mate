# 자동 검사와 ECS 배포 연결

자동 CI는 `main` push와 `main` 대상 PR의 생성·재개·커밋 갱신 때 실행한다. 중간 스택 PR은 최종 변경이 `main` 대상 PR에 모일 때 함께 검증한다. 중간 브랜치를 따로 확인하려면 다음 명령을 사용한다.

```sh
gh workflow run ci.yml --repo cloud-project-mobility/make_drive_mate --ref <branch>
```

동일 PR이나 `main`에 연속으로 커밋하면 GitHub가 이전 CI를 취소한다. 수동 검증은 별도 그룹에서 실행하므로 배포용 CI를 취소하지 않는다. 현대 실험 검사는 같은 브랜치 조건에 실험 경로 필터를 추가한다. Android APK와 기존 FastAPI 품질 검사는 수동 실행한다.

서울 운영 배포에서 GitHub OIDC 인증, ECR 이미지 확인, ECS revision 교체까지 성공한 기록이 있다. 자동 배포에는 저장소의 `AWS_ROLE_ARN`이 필요하며, 수동 배포에는 성공한 `main` push CI 실행 번호가 필요하다. [서울 CD 실행 기록](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/46994088725)

## CI 산출물

PR의 실제 merge commit 부모가 이벤트의 base·head와 일치하고 문서·증거만 바뀌면 변경 범위 확인 후 종료한다. 코드가 섞였거나 판정이 불확실하면 Spring·Python·웹 검사를 모두 실행한다. `main` push는 마지막 커밋이 문서 변경이어도 전체 소스를 검증해 release를 만든다. 직전 코드 변경의 CI가 취소된 경우 그 수정까지 배포하기 위해서다. 수동 CI도 전체를 검사하며 release는 만들지 않는다.

Maven·npm·pip 의존성 캐시를 사용한다. Android의 Gradle 캐시 키에는 Expo prebuild 전부터 존재하는 `package-lock.json`, `app.json`, APK 워크플로 파일이 들어간다. JAR·웹·APK는 해당 실행에서 빌드하고 검증한다.

- Java 17에서 Spring Maven verify 후 JAR를 보관한다.
- Python 3.12의 고정 의존성으로 ML·전처리·RAG·AWS·컨테이너 단위 테스트를 수행한다. 실제 OpenAI·온비드 호출은 하지 않는다.
- Node 24에서 npm ci/check, Expo 의존성 검사와 웹 export를 수행한다. 선택 Playwright 검사가 임시 Spring/H2와 내보낸 웹 산출물을 검증한다.
- 모두 통과한 main push만 `code-release-<소스 SHA>` artifact를 만든다. ZIP 파일별 해시, ZIP SHA-256 및 소스 SHA를 포함한다.

`EXPO_PUBLIC_KAKAO_JAVASCRIPT_KEY`는 GitHub Actions **변수**로 웹 빌드에 전달하는 공개 브라우저 키다. REST/Admin/OpenAI 키를 넣지 않는다. 카카오 도메인 등록과 지도 활성화는 별도다. 로컬 키 변경 후 export는 Metro 캐시 제거를 위해 `npm run export:web -- --clear`로 실행한다.

공개 저장소·코드 ZIP·컨테이너 context에는 개인 문서, 데이터, 모델, RAG 본문/색인, 계정 설정, 환경 파일을 넣지 않는다. CI는 재학습·임베딩·운영 모델 승격을 하지 않는다. 컨테이너 코드는 검증한 동일 SHA checkout에서, JAR/dist는 그 CI 실행 artifact에서 가져온다.

## AWS 연결 계약

`ecs-foundation.json` 및 `ecs-service.json`으로 필요한 인프라를 먼저 구성한다. `cicd-ecs.json`은 기존 ECR/ECS 출력과 **기존 GitHub OIDC Provider ARN**으로 배포 역할만 만든다. 계정 정책이나 서비스 연결 역할 생성 권한을 우회하지 않는다. 실제 권한 연결과 최초 배포는 별도 확인 사항이다.

| GitHub Actions 변수 | cicd-ecs.json 출력 |
|---|---|
| `AWS_ROLE_ARN` | `RoleArn` |
| `AWS_REGION` | `Region` |
| `ECR_REPOSITORY` | `RepositoryName` |
| `ECS_CLUSTER` | `ClusterName` |
| `ECS_SERVICE` | `ServiceName` |
| `ECS_API_TASK_FAMILY` | `ApiTaskFamily` (일반적으로 서비스 스택 이름 + `-api`) |

장기 AWS 키는 GitHub에 저장하지 않는다. 신뢰 조건은 audience `sts.amazonaws.com`과 실제 확인한 불변 subject `repo:cloud-project-mobility@341333303/make_drive_mate@1445282042:ref:refs/heads/main`의 정확한 일치다. subject가 달라질 수 있는 workflow `environment:` 설정은 현재 넣지 않는다.

기본 배포 역할은 지정 ECR 저장소의 조회·업로드, API task family의 revision 등록, 지정 서비스의 조회·갱신을 허용한다. 정적 배포를 함께 설정하면 전용 버킷의 `web/releases/`·`web/shared/`와 지정한 CloudFront KeyValueStore에 한정해 권한을 추가한다. PassRole은 execution/API role 두 개를 ECS tasks에 전달하는 것으로 제한한다. cycle 역할, 임의 RunTask, Secrets Manager·비공개 데이터 버킷·DB·SSM 권한은 없다. `ecr:GetAuthorizationToken`, `ecs:DescribeTaskDefinition`은 AWS 권한 모델 때문에 Resource `*`를 사용한다. task에는 비밀값 대신 런타임 참조를 둔다.

코드 배포자는 실행 코드를 통해 애플리케이션 역할 권한을 사용할 수 있으므로 높은 신뢰가 필요하다. main 보호·리뷰·배포 실행 권한을 운영자가 제한해야 한다.

## 배포와 복구

1. 실패·취소된 CI, PR, 수동 CI, 이벤트 시점에 이미 지난 SHA는 운영 배포 슬롯에 들어가지 않는다. 운영 슬롯은 실행 1개와 교체 가능한 대기 1개다. 새 후보가 오면 기존 대기 후보를 취소한다. 실행을 시작한 자동 후보는 GitHub API로 트리거한 CI의 저장소·워크플로·브랜치·성공 여부를 확인한다. 슬롯을 기다리는 동안 `main`이 바뀌었다면 현재 SHA에 성공한 `ci.yml` push 실행이 있는지 조회한다. 있으면 그 실행 번호와 SHA로 검증·배포하고, 없으면 AWS 인증 전에 종료한다. 이 과정은 이전 이벤트가 늦게 도착해 최신 후보의 대기 자리를 차지한 경우에도 최신 산출물을 보존한다. 수동 배포는 입력한 성공 실행을 사용한다. 수동 복구도 운영 슬롯을 기다리는 동안 새 후보로 교체될 수 있으므로 Actions에 취소로 표시되면 필요한 복구를 다시 실행한다.
2. 해당 소스 SHA로 checkout하고 그 실행의 artifact만 받아 ZIP 정체성·허용 경로·전체/파일 해시를 검사한다.
3. `deploy_ecs.py stage`는 JAR/dist만 새 checkout에 꺼낸다. 기존 파일은 덮어쓰지 않는다. `prepare_context.py`가 허용된 코드만 새 context로 모은다.
4. OIDC로 인증하여 linux/amd64 이미지를 빌드하고 ECR에 소스 SHA 태그로 올린다. 저장소는 제외 규칙 없는 IMMUTABLE이어야 한다. 같은 SHA가 이미 있으면 재사용하며, 실행에는 `repository@sha256:...` digest를 사용한다. Docker 인증은 임시 config에만 저장한다.
5. 빌드 뒤 OIDC 자격 증명을 다시 받아 배포·복구 시간을 확보한다. 서비스가 안정된 단일 task인지, API family·Fargate·awsvpc·api/nginx 두 health check·회로 차단기 rollback·허용된 배포 비율(100/200 또는 0/100)을 확인한다.
6. 자동 모드는 이미지 빌드·업로드 뒤 ECS 배포 직전에도 main SHA를 다시 조회한다. 준비 중 main이 바뀌면 ECS 갱신을 시작하지 않는다. 수동 모드에는 이 최신 SHA 제한을 적용하지 않는다. 기본 모드는 현재 task의 역할·환경·비밀 참조·볼륨·CPU/메모리를 유지하고 두 컨테이너의 이미지를 같은 digest로 교체한다. Hyundai Sample 설정을 명시하면 API 컨테이너의 해당 환경 플래그와 비밀 참조도 함께 반영한다. 준비 중 서비스가 바뀌면 중단한다.
7. 새 revision으로 갱신하고 최대 약 20분 안정화를 기다린다. waiter가 성공해도 **기대한 새 revision이 COMPLETED인지** 재확인한다. 회로 차단기가 이전 revision으로 복구한 경우는 배포 실패다.
8. 실패하면 이번/이전 revision일 때만 이전 revision 복구 및 안정화를 확인한다. 다른 운영자 revision이 관찰되면 덮어쓰지 않는다. 복구 미확인은 재시도 전에 ECS를 점검한다. 비밀 없는 image.json/ecs-deployment.json을 artifact로 남긴다.

서울 서비스 템플릿은 ECS 배포 비율을 100/200으로 설정한다. 이전 0/100 서비스도 배포 도구가 지원한다. 운영 배포 슬롯은 ECS 안정화, 실패 시 복구, 필요한 웹 버전 전환이 끝날 때까지 유지한다. 같은 서비스에 콘솔이나 다른 도구로 갱신을 병행하면 이 잠금이 적용되지 않는다. [서울 서비스 정의](../infra/aws/google-seoul-service.json)

모델/RAG/개인 데이터는 이미지에 없다. 컨테이너는 현재 task의 비공개 release 위치와 SHA를 유지해 허용된 데이터 파일만 가져온다. CD는 이 위치나 운영 모델을 변경하지 않는다. 의존성은 새 이미지에서 고정 requirements로 설치·검사한다. DB 스키마·모델 인터페이스는 별도 호환성 검토가 필요하며 이미지 rollback은 DB 변경을 취소하지 않는다.

cycle은 별도 스택에서 운영한다. 일일 요청은 03:00 KST에 예약하고 03:05~04:45의 기동 창에서 큐를 확인하도록 템플릿을 구성했다. 새 템플릿의 실제 계정 활성 여부는 운영자가 조회해야 한다. [갱신 일정과 복구](../infra/aws/ECS-CYCLE-SCHEDULE.md). cycle 이미지 변경은 별도 검토 후 CloudFormation ImageUri 갱신으로 수행한다. API의 CLI 갱신은 CloudFormation과 task revision 차이를 만들므로 후속 스택 갱신 시 현재 승인한 ImageUri를 지정하고 변경 세트를 검토한다. 오래된 ImageUri를 다시 적용하지 않는다.

## 검증 범위와 이전 경로

11월 29일 구현 커밋 `9e5b6ab`의 로컬 JAR·웹·Python 파일에서 배포용 linux/amd64 OCI 이미지를 빌드하고 8개 레이어와 실행 설정을 검사했다. 해당 이미지의 registry push와 AWS 배포는 0회였다. [OCI 이미지 digest와 실행 검증](evidence/2026-11-29/oci-image.json) · [GitHub CD·APK 실행 조회](evidence/2026-11-29/workflow-readiness.json).

합성 AWS 클라이언트 테스트는 runtime 설정 보존, 불안정 서비스 거절, 기대 revision 확인, 자동 rollback을 성공으로 오인하지 않음, 복구/동시 변경 보호, 제한된 artifact 추출, 불변 이미지 재사용, OIDC/IAM 계약을 검증한다. 실제 ECR push, ECS 안정화·복구, OIDC 연결은 별도 실환경 검증이 필요하다.

```bash
python -m unittest discover -s infra/aws -p test_deploy_ecs.py -v
python -m unittest discover -s infra/aws -p test_cycle_worker.py -v
node --test scripts/test-ci-workflow.cjs scripts/test-deploy-workflow.cjs
cfn-lint --format json --regions ap-northeast-2 -t infra/aws/cicd-ecs.json
```

기존 cicd.json 및 deploy_release.py publish/apply는 EC2/SSM 경로로 보존하며 현재 deploy.yml은 호출하지 않는다. deploy_release.py의 ZIP 생성·검사는 계속 사용한다. quality.yml은 기존 Python 검사와 Spring·Expo 통합 검사를 수동으로 실행한다.

공식 근거: [서비스 갱신](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_UpdateService.html), [회로 차단기와 rollback](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-circuit-breaker.html), [task 등록](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_RegisterTaskDefinition.html), [ECS 권한 범위](https://docs.aws.amazon.com/service-authorization/latest/reference/list_ecs.html), [ECR 업로드 권한](https://docs.aws.amazon.com/AmazonECR/latest/userguide/image-push-iam.html), [GitHub AWS OIDC](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws).


## Expo compatibility prerequisite · 2026-11-09

Calendar verification found that the existing SDK 57 dependency set failed Expo's online compatibility check before browser tests could run. Update only the five reported patches: Expo 57.0.32, constants/location 57.0.23, notifications 57.0.25, and router 57.0.30, together with the lockfile. Keep `npx expo install --check` enabled in CI. This is a patch compatibility prerequisite, not an SDK upgrade or deployment. See the [Expo CLI installation guidance](https://docs.expo.dev/more/expo-cli/#install).

## 정적 origin 선택 시의 동일 release 검증

기존 앱 origin은 같은 Nginx/API 이미지 배포 경로를 사용한다. 선택적 S3 origin의 배포는 동일 CI archive의 웹 파일을 먼저 검증·stage하고, ECS가 해당 release로 안정화된 뒤에만 CloudFront KeyValueStore의 revision을 ETag로 바꾼다. stage, API 배포, 웹 전환과 이전 쌍 복원 방법을 운영 문서에 정리했다. [정적 웹 배포와 복구](STATIC-WEB.md)
