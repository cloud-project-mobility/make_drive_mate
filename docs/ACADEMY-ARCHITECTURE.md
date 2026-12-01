# DriveMate AWS Academy 아키텍처

교육용 DriveMate는 브라우저에서 가입하고, 내 차량을 서버에 저장하고, 다른 기기에서 다시 불러올 수 있는 웹 서비스다. 공개 HTTPS 주소 하나가 Expo 웹 화면과 Spring API를 함께 제공한다. 계정 데이터는 웹 서버를 교체한 뒤에도 남도록 전용 암호화 디스크에 둔다. 가격 모델과 외부 공급자를 연결하지 않은 상태에서도 사용자 입력만으로 유지비를 비교하고 기기에 주행을 기록할 수 있다. [교육용 웹](https://hb1cl5efq8.execute-api.us-east-1.amazonaws.com) · [사용법과 검증 기록](ACADEMY-DEPLOYMENT.md)

| 식별 항목           | 2026년 11월 29일 공개 검증 기준                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 계정 환경 및 위치   | AWS Academy Learner Lab, 미국 동부 버지니아 북부 `us-east-1`, CloudFormation 스택 `drivemate-academy`                                              |
| 실행 중인 앱의 소스 | `4a0a025f9d17a6c63e193febaa30707e52033e01`                                                                                                         |
| CloudShell 빌드     | Expo 57.0.34 웹, Node.js 24, Java 17 Spring Boot JAR                                                                                               |
| 배포 ZIP            | 66,060,052바이트, SHA-256 `0812c8dddb73c2b264144505707cf4d5c3c22b9b6d830e12805407758eb3a089`                                                       |
| 검증한 공개 경로    | 웹 자산 37개·22,999,156바이트가 빌드와 일치. Spring 상태 조회, 가입·로그인·차량 저장·다른 브라우저에서 조회, 서버 교체 후 두 계정의 백업 복원 확인 |

앱 소스 커밋은 실행 코드의 식별자다. 문서와 운영 증거를 추가한 인계 커밋은 배포 이후일 수 있다. [릴리스·인프라·브라우저 검증 원본](evidence/2026-11-29/academy-deployment.json)

## 공개 요청이 서버에 도달하는 경로

```mermaid
flowchart LR
    Browser["브라우저 · Expo 웹"]
    Gateway["API Gateway HTTP API<br/>공개 HTTPS"]
    Link["VPC Link"]
    NLB["내부 Network Load Balancer<br/>두 가용 영역"]
    subgraph Host["EC2 t3.small 한 대"]
        Web["nginx · 8080"]
        Files["버전별 웹 자산"]
        Spring["Spring Boot · 127.0.0.1:18085"]
        Web -->|"화면·이미지·JS"| Files
        Web -->|"/api/v1/*"| Spring
    end
    DB[("8 GiB 암호화 gp3<br/>계정별 H2")]
    Browser --> Gateway --> Link --> NLB --> Web
    Spring --> DB
```

브라우저는 페이지를 받은 호스트의 `/api/v1`에 요청한다. API Gateway의 기본 경로가 요청 경로를 보존해 VPC Link로 전달한다. VPC 내부에서는 NLB의 TCP 8080 리스너가 EC2의 nginx로 연결한다. 보안 그룹은 VPC Link → NLB → 원본 순서의 8080 연결을 허용한다. 원본의 공인 IPv4는 OS 패키지를 받는 송신 경로에 쓰며, 일반 인터넷에서 원본으로 들어오는 포트는 열지 않았다. 외부 TLS는 API Gateway에서 종료한다. [배포 템플릿의 Integration, Listener, 보안 그룹](../infra/aws/academy/retained-volume-template.json)

nginx는 웹 경로에 정적 파일이나 SPA의 `index.html`을 제공하고, API 경로를 루프백의 Spring으로 넘긴다. API 응답에는 `no-store`를, 진입 HTML에는 `no-cache`를 설정한다. Spring은 전달받은 공개 HTTPS 호스트로 요청을 해석한다. NLB는 원본의 `/api/v1/health`를 HTTP로 확인한다. 이 엔드포인트는 DB에서 계정 테이블을 조회한 뒤 상태를 반환한다. 실제 페이지가 열리는지, 로그인 주체가 자기 데이터를 읽는지는 별도의 공개 인수 검사로 확인한다. [nginx와 systemd 설정](../infra/aws/academy/origin-bootstrap.sh) · [Spring 상태 API](../backend-spring/src/main/java/com/drivemate/api/CoreController.java) · [DB 상태 확인](../backend-spring/src/main/java/com/drivemate/api/Store.java)

### 브라우저가 다시 내려받는 파일

nginx는 파일명에 콘텐츠 해시가 들어간 Expo JS와 정적 자산의 성공 응답(200·206·304)에만 `public, max-age=31536000, immutable`을 설정한다. HTML과 해시 없는 정상 파일은 `no-cache`로 재검증한다. API·인증 응답과 404 등 오류는 `no-store`다. 따라서 같은 이름의 최신 HTML은 다시 확인하고 이미 받은 동일 버전 JS·이미지는 재사용할 수 있다. API 응답과 사용자의 차량 목록은 공유 캐시에 저장하지 않는다. [응답 상태와 URI에 따른 nginx 정책](../infra/aws/academy/origin-bootstrap.sh)

처음 접속할 때는 `Accept-Encoding`으로 협상한 JS 압축이 전송량을 줄인다. 공개 사이트의 진입 JS는 변경 전 gzip을 요청해도 1,643,829바이트였고, 적용 후 gzip 전송은 454,667바이트였다. 절감량은 **1,189,162바이트(72.34%)**다. 압축 해제한 SHA-256은 빌드와 같은 `e6d9d534720492c232c64e9e2928b3fe192ebe10420b1e1f6a8a810162950c94`였다. 360px Chromium의 Resource Timing에서 응답 헤더 추정치를 포함한 첫 진입 JS 전송량은 454,967바이트였고, 같은 프로필에서 다시 탐색했을 때는 0바이트였다. 두 번 모두 디코딩된 크기는 1,643,829바이트였다. 이 수치는 진입 JS 한 파일의 전송량이며 페이지 전체의 지연 시간은 별도 측정 대상이다. 읽기 전용 검사기는 HTML, JS의 두 전송 형식과 `Vary: Accept-Encoding`, API 상태, 인증 없는 응답, 존재하지 않는 자산을 공개 URL에서 확인한다. [공개 전달 검사기](../infra/aws/academy/check_delivery.py) · [압축·캐시·브라우저 측정 기록](evidence/2026-11-29/academy-devops.json)

## 계정, 차량, 기록의 소유권

| 데이터                               | 기록 위치와 동작                                                                                                                                        | 다른 기기에서의 동작                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 로그인                               | Spring이 이메일과 솔트가 있는 PBKDF2 비밀번호 해시를 저장한다. 난수 세션 토큰은 브라우저 메모리에, 토큰의 SHA-256 해시와 만료 시각은 DB에 둔다.         | 다시 로그인해 새 세션을 연다. 로그아웃하면 해당 토큰은 401을 받는다.                                                 |
| 계정에 등록한 차량                   | 로그인 상태에서 등록하면 `PUT /api/v1/vehicles/{id}`로 저장한 후 기기 차고에 반영한다. 서버는 토큰에서 확인한 계정 ID와 차량 ID를 조합해 조회·변경한다. | **내 차 → 계정에 저장한 차량 불러오기 → 계정 차량 불러오기**로 조회하고, 원하는 차량을 기기에 추가한다.              |
| 기기의 차량·정비·이동 계획·주행 기록 | 프런트엔드 도메인에서 검증한 변경만 AppProvider가 AsyncStorage에 기록한다. 계정 범위가 바뀔 때 이전 차고를 분리한다.                                    | 계정 차량 등록은 차량 정보만 다룬다. 전체 기기 기록을 옮기려면 별도로 백업하고 복원한다.                             |
| 계정 백업                            | `/api/v1/state`에 계정별 스냅샷 한 건, revision, 저장 시각을 보관한다. 백업에는 차량, 정비 이력·비용, 이동 계획, 완료한 주행과 설정이 들어갈 수 있다.   | 사용자가 서버 백업을 읽고 복원을 확인하면 현재 기기 기록을 교체한다. 진행 중인 주행은 복원 대상으로 허용하지 않는다. |
| 유지비 비교 · 위치                   | 월 주행거리와 유지비 입력은 화면 메모리에서 계산한다. 위치 기록은 사용자 동작과 기기 권한이 필요하며 백그라운드 전환 시 일시정지한다.                   | 직접 입력 계산은 서버에 저장하지 않는다. 교육 환경에서는 다른 기기로 위치를 중계하는 WebSocket 기능을 꺼 두었다.     |

서버는 요청 본문에서 사용자 ID를 선택하도록 허용하지 않는다. 계정 식별자는 Bearer 토큰의 유효성·만료를 확인한 뒤 결정한다. 기기 상태와 서버 백업에는 개인 이동 정보가 포함될 수 있으므로 운영 증거에는 응답 본문 대신 검사 결과·해시를 남겼다. [인증·세션 저장](../backend-spring/src/main/java/com/drivemate/api/Store.java) · [계정별 차량 등록](../backend-spring/src/main/java/com/drivemate/api/VehicleRegistrationService.java) · [기기 차고의 계정 전환](../src/services/deviceGarage.ts) · [주행 기록 수명주기](../src/services/useTripRecorder.tsx)

### 백업을 저장하던 두 기기가 서로 덮어쓰지 않는 과정

1. 기기에서 **계정별 서버 백업**을 열고 `GET /api/v1/state`로 현재 revision을 확인한다. 첫 백업 전에는 revision 0, 본문과 시각은 null이다.
2. 사용자가 저장을 확인하면 `PUT /api/v1/state`에 `expected_revision`과 상태를 보낸다. 서버는 차량 참조, 거리, 필드 형식과 완료된 주행 상태를 검사한다. 계정 행에 트랜잭션 잠금을 잡고 저장한 뒤 증가한 revision과 시각을 반환한다.
3. 통신 중 응답을 잃었을 때 같은 내용을 재전송하면 기존 revision·시각이 반환된다. 다른 기기가 먼저 새 내용을 저장했다면 오래된 revision의 변경은 HTTP 409 `revision_conflict`가 된다. 기기에서는 최신 서버 백업을 다시 확인한 뒤 어느 내용으로 진행할지 결정한다.
4. 서버 교체 때 두 합성 계정에 같은 차량 ID를 쓰되 다른 차량 정보·정비 비용을 기록했다. 교체 뒤 각 계정의 revision 2, 전체 백업 내용과 서버가 기록한 시각이 교체 전과 일치했다. 이 검사는 원본 디스크를 교체 EC2에 다시 붙인 경로의 결과다. [백업 API](../backend-spring/src/main/java/com/drivemate/api/CoreController.java) · [입력과 참조 검증](../backend-spring/src/main/java/com/drivemate/api/SnapshotValidator.java) · [공개 검증 기록](evidence/2026-11-29/academy-deployment.json)

## 데이터와 모델의 출처

- **직접 입력 비교**는 월 거리와 월 유지비에 0·6·12개월을 곱한다. 예를 들어 750.5km와 12.3456만 원을 입력하면 6개월의 추가 거리는 4,503km, 지출은 740,736원이다. 가정이 바뀌면 계산 결과를 지우며 가격·감가·매도 시점 추천을 산출하지 않는다. [계산식](../src/domain/holdingCosts.ts) · [공개 화면](evidence/2026-11-29/academy-holding-cost-result-360.png)
- **공매 가격 분석**은 원래 승인된 온비드 학습 자료와 검증된 모델 번들이 필요한 별도 경로다. Academy에 이 자산을 설치하지 않아 실제 분석 요청은 503 `model_unavailable`을 반환했다. 오프라인 합성 예시와 사용자 견적을 사용하는 시뮬레이션은 화면에 가정과 출처를 표시한다. [모델 실행 조건](../backend-spring/src/main/java/com/drivemate/api/ValuationService.java) · [공매 모델 계약과 한계](ONBID-MODEL.md)
- **문서 질의와 외부 공급자**는 권한과 실제 연결을 각각 확인한다. 공개 검증 계정의 문서 질의는 403 `knowledge_forbidden`이었다. 이 배포에는 비공개 검색 인덱스, 외부 AI·지도·캘린더·실차 자격 증명을 넣지 않았다. 설정은 `DRIVEMATE_PROVIDER_MODE=disconnected`, `DRIVEMATE_ALLOW_LLM=false`다. [문서 권한 확인](../backend-spring/src/main/java/com/drivemate/api/KnowledgeController.java) · [원본 실행 설정](../infra/aws/academy/origin-bootstrap.sh)

## 빌드, 배포, 서버 교체

```mermaid
flowchart LR
    Source["소스 커밋 + 의존성 잠금 파일"]
    Build["AWS CloudShell<br/>Spring 패키징 · Expo 웹 export"]
    Verify["JAR 기동 · 웹 파일 목록<br/>ZIP과 파일별 SHA-256 검증"]
    S3[("비공개 S3<br/>커밋·해시별 코드 ZIP")]
    Boot["EC2 부팅 스크립트<br/>볼륨·해시 확인 후 서비스 시작"]
    Check["HTTPS 웹 파일 · 계정·차량·백업 인수 검사"]
    Source --> Build --> Verify --> S3 --> Boot --> Check
```

1. CloudShell에서 공개 기준 소스와 증분 Git 번들로 지정 커밋을 복원했다. Java 17로 JAR를 만들고 잠금 파일로 JS 의존성을 설치한 뒤 Expo SDK 호환성 확인과 웹 export를 수행했다. 임시 H2와 함께 JAR를 기동한 빌드 검사는 `mock`, 공개 서버의 최종 검사는 `disconnected`로 실행했다.
2. 코드 전용 ZIP에 웹 자산·JAR와 코드 매니페스트를 담고, 공개 접근 차단·암호화를 확인한 전용 S3에 `releases/<앱 커밋>/<ZIP SHA-256>/code-release.zip`으로 게시했다. EC2 원본은 인스턴스 프로파일 없이 S3 게이트웨이 엔드포인트로 고정 객체를 읽는다. 버킷 정책은 지정한 엔드포인트, 원본 사설 주소와 HTTPS 조건을 함께 요구한다.
3. 부팅 스크립트는 데이터 EBS의 일련번호와 장치, ext4 볼륨 레이블 `DRIVEMATE_LAB`를 검사해 `/var/lib/drivemate`에 마운트한다. ZIP·매니페스트·개별 파일 해시를 확인한 새 릴리스의 `dist/`와 `app.jar`를 설치하고 `/opt/drivemate-lab/current`가 해당 버전을 가리키게 한다. systemd는 전용 사용자로 JVM을 실행한다. H2의 저장 경로는 `/var/lib/drivemate/app/drivemate`다.
4. 이번 배포에서는 기존 EC2를 정상 정지하고 계정 디스크의 암호화 스냅샷 완료를 확인한 뒤 서버를 교체하고 기존 데이터 볼륨을 다시 연결했다. NLB와 VPC Link의 상태, 공개 상태 응답, 빌드와 웹 파일의 바이트 일치, 계정별 데이터의 연속성을 각각 검사했다. [코드 패키징](../infra/aws/deploy_release.py) · [CloudFormation](../infra/aws/academy/retained-volume-template.json) · [부팅 스크립트](../infra/aws/academy/origin-bootstrap.sh) · [실제 배포 증거](evidence/2026-11-29/academy-deployment.json)

**템플릿 변경 전 검사.** S3 정책에 허용한 객체, EC2가 내려받는 객체, 부팅 스크립트에 넘기는 소스 커밋이 하나의 릴리스를 가리켜야 한다. 운영자는 설치 스크립트를 수정한 뒤 `release.py sync`로 템플릿 안의 압축 사본을 갱신하고 변경 내용을 검토한다. `check`는 소스 커밋 연결, 스크립트의 바이트 일치, EC2 사용자 데이터 크기를 확인한다. 빌드에서 기록한 해시와 ZIP을 함께 주면 파일별 해시·허용 경로·설치 용량도 확인한다. 이 두 명령은 실행한 환경의 파일을 다룬다. 운영 후속 변경에서는 CloudShell에서도 이 검사기로 AWS가 빌드한 실제 66,060,052바이트 ZIP을 독립적으로 검증했다. [템플릿 동기화 및 검증 도구](../infra/aws/academy/release.py)

```sh
python3 infra/aws/academy/release.py check
# AWS 빌드 ZIP이 있는 운영 단말에서 수행
python3 infra/aws/academy/release.py check --revision "$APP_REVISION" \
  --archive "$RELEASE_ZIP" --sha256 "$BUILD_RECEIPT_SHA256"
```

### GitHub에서 실행하는 검사

`DriveMate CI`의 기본 경로는 Java 17로 Spring을 검증하고 그 JAR로 웹 브라우저 통합 테스트를 수행한다. 문서 전용 PR에서만 비용이 큰 일부 단계를 줄인다. 검사 대상 merge commit의 첫 번째·두 번째 부모가 PR 이벤트의 base·head와 각각 일치하고, 변경이 `README.md`, `AGENTS.md`, `docs/*.md`, `infra/aws/*.md`, `docs/implementations/**/*.md`, `docs/evidence/**`에만 있어야 한다. 이때 Spring job은 변경 범위 판정을 남기고 JDK 설치·JAR 빌드를 생략하며, web job도 건너뛴다. Python 검사는 계속 실행한다. 빈 diff, 부모 불일치, 코드가 삭제·이동한 변경, 허용 목록 밖의 실험 입력, 코드·워크플로가 섞인 PR은 전체 경로를 따른다. main push와 수동 CI의 빌드 범위는 유지된다. 로컬 분류·워크플로 테스트 7개를 통과했다. 기준 커밋 `2f252ee`까지 첫 부모 변경 31개를 PR이라고 가정한 재생에서는 6개가 단축 조건에 해당했다. 실제 Actions 실행 시간과 비용은 이 계산으로 측정하지 않았다. [기본 CI 정의](../.github/workflows/ci.yml) · [실제 Git 병합을 만드는 범위 판정 테스트](../scripts/test_ci_scope.py)

수동 `Legacy FastAPI quality`는 브라우저 검사에 필요한 JAR를 먼저 빌드하고, 모든 플랫폼을 한 번 export한 뒤 그 정적 웹 결과로 Spring 통합 테스트를 실행한다. 이 CI 정의와 CloudShell로 수행한 Academy 배포는 실행 주체가 다르다. 운영자가 확인한 Academy 배포 근거는 AWS에서 만든 ZIP, 스택 상태 및 외부 HTTPS 검사다. [수동 품질 워크플로](../.github/workflows/quality.yml) · [배포 방식별 CI/CD 이력](CICD.md)

## 운영 점검과 복구 순서

당직자는 아래 읽기 전용 명령으로 같은 Learner Lab의 스택 상태, 원본·디스크 식별자와 공개 응답을 대조할 수 있다. 공개 주소가 바뀌면 현재 스택의 `Url` 출력을 사용한다.

```sh
REGION=us-east-1
STACK=drivemate-academy
aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" \
  --query 'Stacks[0].{status:StackStatus,outputs:Outputs}' --output json
API_URL=$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='Url'].OutputValue | [0]" --output text)
curl --fail --silent --show-error --max-time 10 "$API_URL/api/v1/health"
python3 infra/aws/academy/check_delivery.py "$API_URL" \
  --entry-sha256 e6d9d534720492c232c64e9e2928b3fe192ebe10420b1e1f6a8a810162950c94
```

| 관찰한 현상                         | 확인 순서와 복구 판단                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 사이트 전체가 시간 초과 또는 5xx    | Lab과 해당 리전을 확인하고 스택 이벤트, EC2의 실행 상태, VPC Link의 AVAILABLE, NLB 대상의 healthy 여부를 차례로 확인한다. 중지된 실습을 재개할 때는 스택 출력의 기존 인스턴스와 데이터 볼륨을 식별한 뒤 시작한다.                                                                                                              |
| 서버 교체 후 NLB가 unhealthy        | 대상 그룹의 HTTP 상태 검사 경로를 확인한다. EC2 부팅 콘솔 또는 승인된 호스트 접근에서 `drivemate-lab-bootstrap`, `drivemate-lab-api`, `drivemate-lab-web`의 systemd 상태를 확인한다. 부팅 실패 단계가 volume이라면 계정 EBS ID, 가용 영역, 연결 상태, 레이블부터 대조한다. 기존 데이터 디스크를 포맷하면 복구 대상이 훼손된다. |
| 웹 셸만 열리고 데이터가 보이지 않음 | `/api/v1/health`와 로그인 상태를 각각 확인한다. 401은 세션 재인증, 409는 백업 revision 재조회로 처리한다. 로그인한 계정의 차량 목록과 기기 차고는 별도이므로 **계정에 저장한 차량 불러오기**에서도 확인한다.                                                                                                                   |
| 배포 직후 동작이 달라짐             | 스택의 ArtifactSha256, S3의 소스·해시별 키, 공개 자산의 해시를 비교한다. 롤백 전에는 쓰기를 정상 종료하고 현재 사용자 데이터를 보호한 뒤, H2 버전·스키마와 호환되는 이전 앱을 현재 계정 볼륨에 연결한다. 스냅샷에서 데이터를 되돌려야 하는 경우 같은 가용 영역의 별도 볼륨으로 먼저 복원해 내용을 검증한다.                    |
| 교육용 분석에서만 503 또는 403      | `status=ok`, `backend=spring`, `provider_mode=disconnected`, `location_relay_enabled=false`이면 기본 서비스 정상 여부를 먼저 분리한다. 가격 API의 `model_unavailable`과 문서 API의 `knowledge_forbidden`은 이 배포에서 확인한 응답이다.                                                                                        |

후속 배포에서 정적 전송 정책과 NLB 상태 검사를 갱신하고 CloudFormation의 `UPDATE_COMPLETE`를 확인했다. 같은 EC2 인스턴스, 계정 EBS, API가 유지됐고 NLB 대상은 healthy였다. 검사 간격은 30초에서 15초, 정상 복귀 연속 성공 횟수는 5회에서 2회로 바꿨고 비정상 판정 기준은 연속 실패 2회였다. 이 값은 탐지·복귀에 쓰는 설정이다. 실제 장애 복구 시간은 검사 시점, 대상 상태와 애플리케이션 기동 시간에도 좌우된다. 변경 뒤에도 기존 두 검증 계정의 차량과 revision 2 백업이 보존됨을 확인했다. [DevOps 적용·계정 연속성 기록](evidence/2026-11-29/academy-devops.json)

새 배포의 인수 검사에는 HTTPS 루트와 주요 자산, 임시 계정 가입·로그인, 차량 한 대 저장, 새 브라우저로 같은 계정에서 조회, 로그아웃 토큰 거부를 포함한다. 데이터 디스크를 유지하는 교체라면 두 합성 계정의 서로 다른 스냅샷을 먼저 기록하고 교체 후 본문·revision·시각을 대조한다. 시험을 마치면 생성한 계정만 삭제한다. 배포 기록에는 이메일, 비밀번호, Bearer 토큰과 백업 본문을 남기지 않는다. [실제 계정·복원 검사](evidence/2026-11-29/academy-deployment.json)

## 가용성, 성능과 비용

내부 NLB와 VPC Link는 두 가용 영역을 사용한다. 애플리케이션과 DB를 실행하는 인스턴스는 한 대이며 계정 볼륨은 한 가용 영역에 연결된다. 노드 정지·교체 중에는 서비스가 중단된다. 루트 10GiB와 데이터 8GiB는 각각 암호화한 gp3이고 계정 볼륨의 스택 삭제 정책은 `Retain`이다. 복구 검증은 정상 종료와 보존 볼륨 재연결을 대상으로 했다. 가용 영역 장애 시 자동 전환이나 목표 복구 시간·데이터 손실 한도를 실측한 기록은 없다. [리소스 정의와 보존 정책](../infra/aws/academy/retained-volume-template.json) · [검증한 저장 장치](evidence/2026-11-29/academy-deployment.json)

현재 템플릿의 API Gateway 기본 스테이지는 초당 25요청, 버스트 100, VPC 통합은 29초 제한이다. 이는 설정값이며 실제 처리량 측정값은 아니다. 원본 지연이 늘면 먼저 요청률·4xx/5xx, 통합 지연, NLB 대상 상태, EC2 CPU·크레딧과 EBS 지연을 같은 시간대로 비교한다. 인증 요청에는 앱의 별도 제한도 있다. 여러 원본으로 확장하려면 파일 H2 쓰기 경합과 계정 일관성을 해결할 공유 트랜잭션 DB, 데이터 이전·복구 시험이 선행돼야 한다. [API 제한](../infra/aws/academy/retained-volume-template.json) · [계정 잠금과 제한](../backend-spring/src/main/java/com/drivemate/api/Store.java)

2026년 11월 29일 운영 안내의 24시간 정가 산정은 **하루 약 1.21달러, 30일 약 36달러**다. EC2 t3.small, 내부 NLB, 공인 IPv4 한 개, 총 18GiB gp3을 전제로 했다. 요청·처리량·전송, S3와 스냅샷, 세금과 교육 크레딧이 실제 금액에 영향을 준다. EC2가 중지되어도 NLB와 보존한 저장소 비용은 계속될 수 있다. 산정 일자와 요금 구성은 운영 기록을 따른다. [기준과 요금 출처](ACADEMY-DEPLOYMENT.md#비용과-재개)

## 다른 운영 이력과의 관계

기존 프로젝트의 CloudFront·RDS PostgreSQL·pgvector·ECS Fargate 전환과 일일 온비드 작업은 별도의 운영 이력이다. 기존 실험의 정확도·요금 재생·문서 검색 평가는 각각의 기록에 명시한 버전과 조건을 따른다. 이번 Academy 서비스에서 실측한 범위는 미국 리전의 단일 EC2, 파일 H2와 공개 HTTPS 인수 경로다. [기존 배포 변경 이력](../infra/aws/DEPLOYMENT-STATUS.md) · [기존 일일 배치 설계](../infra/aws/ECS-CYCLE-SCHEDULE.md) · [Academy 공개 검증](evidence/2026-11-29/academy-deployment.json)
