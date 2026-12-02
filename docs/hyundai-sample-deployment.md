# 현대 차량 등록과 AWS 배포

운영 서버에서 로그인 후 `GET /api/v1/vehicles/hyundai-sample`과 `POST /api/v1/vehicles/hyundai-sample?powertrain=ICE`가 모두 405를 반환하면 배포된 API가 이 경로를 처리하지 못하는 상태다. 새 Spring 이미지와 task revision을 먼저 확인한다. 지원 버전에서 아직 저장한 샘플이 없는 계정의 GET은 404 `hyundai_sample_not_found`이고, 설정이 꺼진 서버의 POST는 503 `hyundai_sample_disabled`다.

CloudFormation으로 배포할 경우 기존 `AppSecretArn`의 JSON에 Sample Token과 Sample Car ID를 추가하고 `infra/aws/ecs-service.json`의 `EnableHyundaiSample=true`, `HyundaiSampleAccountIds=<DriveMate 계정 UUID>`를 지정한다. GitHub Actions로 별도 비밀 ARN을 지정할 때는 아래 배포 변수를 사용한다.

이번 경로는 현대 Sample Test의 누적거리 응답을 조회한다. `HYUNDAI_CLIENT_ID`와
`HYUNDAI_CLIENT_SECRET`은 이 Sample Bearer 요청에 사용하지 않는다.

## 지정한 테스트 계정으로 Sample Test 사용

1. 현대 콘솔 Sample Test가 제공한 유효한 토큰과 샘플 차량 ID를 준비한다.
2. AWS Secrets Manager JSON 비밀에 다음 두 필드를 저장한다. 값은 채팅·Git·이미지에 넣지 않는다.
   - `HYUNDAI_SAMPLE_TOKEN`: `Bearer ` 접두어를 제외한 Sample 토큰
   - `HYUNDAI_SAMPLE_CAR_ID`: 콘솔에서 제공한 샘플 차량 UUID
3. ECS **execution role**에 해당 비밀 ARN의 `secretsmanager:GetSecretValue`를 허용한다.
   사용자 관리 KMS 키를 사용한다면 해당 키의 `kms:Decrypt` 권한도 필요하다.
   기존 AppSecretArn에 두 JSON 필드를 추가하면 기존 execution role의 해당 ARN 권한을 활용할 수 있다.
4. GitHub Actions Repository Variables를 설정한다.

| 변수 | 값 |
|---|---|
| `DRIVEMATE_HYUNDAI_SAMPLE_ENABLED` | `true` |
| `HYUNDAI_SAMPLE_SECRET_ARN` | 2번 비밀의 전체 ARN. JSON 키 접미사는 넣지 않음 |
| `DRIVEMATE_HYUNDAI_SAMPLE_ACCOUNT_IDS` | 테스트용으로 가입한 DriveMate 계정의 UUID. 로그인 후 **계정 보안 → DriveMate 계정 ID**에서 복사한다. 여러 개면 쉼표로 구분한다. |

Sample Car ID는 현대가 발급한 차량 식별자다. DriveMate 계정 ID는 어떤 사용자에게 그 샘플을 보여줄지 결정한다. 지정 목록이 비면 모든 사용자가 일반 차주 경로로 들어간다. 서버는 일반 계정의 샘플 요청을 거절한다.

배포는 API 컨테이너의 ECS `secrets`에 두 JSON 키 참조를 추가한다. 토큰과 차량 ID의 평문은
GitHub Actions, 컨테이너 이미지, task definition의 `environment`에 넣지 않는다.
서버 프로세스 시작 시 ECS가 비밀을 환경변수로 주입한다. nginx 컨테이너에는 전달하지 않는다.
전역 `DRIVEMATE_PROVIDER_MODE`와 Kakao/Google 설정은 유지한다.

샘플 배포 변수가 모두 비어 있으면 현재 task 설정을 유지한다. `true`와 유효한 ARN을 함께 지정해야
새 설정이 적용된다. 끄려면 `DRIVEMATE_HYUNDAI_SAMPLE_ENABLED=false`로 바꾸고 ARN과 계정 목록 변수를 비운다.
이 경우 API 컨테이너에서 두 샘플 secret 참조도 제거한다. 설정만 바뀌어도 새 task revision이 배포된다.

Fargate Linux platform 1.4.0 이상과 Secrets Manager에 접근할 수 있는 네트워크가 필요하다.
이미 실행 중인 task는 비밀을 자동 갱신하지 않는다. 토큰 값만 교체한 경우 같은 이미지·같은 ARN으로
배포를 다시 실행하면 `already_deployed`가 될 수 있으므로 별도로 새 task 배포를 수행해야 한다.

## 일반 계정으로 본인 차량 등록

1. 현대 개발자 콘솔에서 앱의 서비스 검수, 이용 가능한 차종 및 데이터 권한을 확인한다. 웹 콜백은 운영 도메인의 `/api/v1/integrations/hyundai/callback`으로 등록한다. 현 CloudFront 주소는 `https://d2a3l7qimjk3ir.cloudfront.net/api/v1/integrations/hyundai/callback`이다.
2. Secrets Manager의 JSON에 `HYUNDAI_CLIENT_ID`, `HYUNDAI_CLIENT_SECRET`, `HYUNDAI_REDIRECT_URI`, `HYUNDAI_TOKEN_ENCRYPTION_KEY`를 설정한다. 암호화 키는 차주 토큰을 저장하는 전용 32바이트 키를 Base64 URL 형식으로 인코딩한다. ECS execution role에 이 비밀을 읽을 권한이 있어야 한다.
3. 기존 운영 PostgreSQL에 저장소의 `backend-spring/src/main/resources/schema.sql`을 먼저 적용한다. ECS의 자동 SQL 초기화는 꺼져 있다. [기존 DB 배포 순서](FINAL-STATUS.md)
4. GitHub **Settings → Secrets and variables → Actions → Variables**에서 `DRIVEMATE_HYUNDAI_OWNER_ENABLED=true`와 `HYUNDAI_OWNER_SECRET_ARN`을 지정한다. CloudFormation을 사용한다면 `AppSecretArn`에 네 필드를 넣고 `EnableHyundaiOwner=true`를 지정한다. 새 API task가 정상 상태가 된 뒤 앱에서 로그인한다.
5. **내 차 등록 → 현대 차량 불러오기**에서 현대 계정으로 로그인하고 차량 정보 제공에 동의한다. 브라우저에 표시된 8자리 확인 코드를 앱에 입력한 뒤 본인의 차량을 골라 등록한다. 현대 차량을 연동할 수 없는 경우에는 **수기로 차량 등록**을 선택한다.

APK 1.0.5의 배포 빌드는 실행 시 CloudFront의 HTTPS 주소로 연결한다. 기기에 예전 개발용 서버 주소가 저장되어 있어도 해당 주소를 사용하지 않는다. 같은 CloudFront에서 API task를 새 버전으로 교체하면 사용자가 폰에서 서버를 설정할 필요가 없다.

[현대 서비스 검수](https://developers.hyundai.com/web/v1/hyundai/guide_launch) · [현대 차량 정보 제공 동의](https://developers.hyundai.com/web/v1/hyundai/specification/data/service_agreement) · [ECS의 Secrets Manager JSON 키 주입](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html)
