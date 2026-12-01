# DriveMate AWS Academy 교육용 웹

미국 동부 버지니아 북부(`us-east-1`) Learner Lab의 별도 서비스다. Chromium이나 휴대전화 브라우저에서 접속한다. 첫 화면에서 **예시 차량으로 둘러보기**를 고르면 가입 전에 기능을 확인할 수 있다. 내 차량을 계정에 보관하려면 첫 화면의 **계정 만들기**를 누르고 차량 등록을 이어간다. [교육용 DriveMate 열기](https://hb1cl5efq8.execute-api.us-east-1.amazonaws.com)

## 직접 해볼 수 있는 기능

- **보유 기간별 유지비**. 분석 화면에서 **직접 입력한 유지비 비교**를 열고 월 예상 주행거리와 월 유지비를 입력한다. 예를 들어 월 750.5 km·12.3456만 원이라면 6개월 누적은 4,503 km·740,736원, 12개월 누적은 9,006 km·1,481,472원이다. 브라우저 안에서 계산하며 차량 시세나 매도 차익을 추정하지 않는다.
- **계정별 차량과 백업**. 가입·로그인 후 차량을 등록할 수 있다. 계정 화면에서 직접 저장한 백업에는 별도 버전이 붙고, 복원은 확인을 거친다. 이 환경은 외부 공급자 설정을 `disconnected`로 두고 Spring과 디스크 데이터베이스로 계정을 처리한다.
- **주행 기록**. 이동 계획에서 **이 기기로 주행 기록**을 눌러 시작한다. 위치 권한은 기기에서 직접 허용한다. Academy의 HTTP API는 기기 간 WebSocket 공유를 제공하지 않아 화면에 그 상태를 안내한다.
- **가격과 문서 분석**. 개인용 온비드 학습 모델·원본, 권한이 필요한 문서 인덱스, 유료 AI, Kakao 지도 키, Google 및 실차 계정은 연결하지 않았다. 예시 자료와 입력 기반 계산은 화면에 출처를 표시한다.

## 배포와 저장

CloudShell에서 Git 커밋 `4a0a025f9d17a6c63e193febaa30707e52033e01`의 Expo SDK 57 웹과 Java 17 Spring JAR를 새로 빌드했다. 웹 파일은 37개이며 프런트엔드는 현재 HTTPS 호스트의 API를 사용한다. 코드 전용 ZIP은 66,060,052바이트, SHA-256은 `0812c8dddb73c2b264144505707cf4d5c3c22b9b6d830e12805407758eb3a089`이다. CloudShell에서 임시 H2로 실행한 빌드 검사와 실제 교육용 환경의 검사 결과는 별도로 기록한다.

CloudFormation 스택 이름은 `drivemate-academy`다. HTTP API → VPC Link → 내부 Network Load Balancer → EC2의 nginx와 Spring 순으로 요청을 처리한다. 원본 서버는 `t3.small` 1대이며 운영 데이터는 암호화한 8 GiB gp3 EBS의 파일 기반 H2에 저장한다. 10 GiB 시스템 디스크와 계정 디스크는 별개다. 데이터 볼륨의 스택 삭제 정책은 `Retain`이다. AWS가 관리하는 HTTPS 주소와 공개 접근 차단을 적용한 비공개 S3 빌드 보관함을 사용한다.

## 비용과 재개

정가 기준으로 하루 24시간 운영하면 기본 비용은 약 **USD 1.21/일**, 30일은 약 **USD 36**이다. 버지니아 북부의 Linux t3.small, 내부 NLB 1대, 공개 IPv4 주소 1개, 총 18 GiB gp3을 기준으로 계산했다. 요청 수, 처리량, 전송량, 스냅샷·S3 저장, 세금과 교육 크레딧 적용에 따라 실제 청구액이 달라진다. 작업 시작 시 Academy 화면에는 50달러 중 약 1.30달러 사용으로 표시됐다. 최종 청구액은 해당 계정에서 확인한다. [EC2 가격](https://aws.amazon.com/ec2/pricing/on-demand/) · [로드밸런서 가격](https://aws.amazon.com/elasticloadbalancing/pricing/) · [IPv4 가격](https://aws.amazon.com/vpc/pricing/) · [EBS 가격](https://aws.amazon.com/ebs/pricing/)

Learner Lab 중지·만료 후 접속이 안 되면 같은 Lab을 시작하고 `us-east-1`의 해당 스택에서 `InstanceId` 출력을 확인한다. 그 EC2가 중지 상태라면 기존 인스턴스를 시작한다. 내부 대상이 healthy가 된 다음 공개 상태 API를 확인한다. EC2만 중지해도 NLB와 저장소에는 요금이 발생할 수 있다. 철거가 필요할 때는 계정 백업과 EBS 스냅샷을 먼저 확인하고, 스택 삭제 후에도 보존되는 계정 볼륨·스냅샷·S3 산출물을 별도로 확인한다. [서버 상태](https://hb1cl5efq8.execute-api.us-east-1.amazonaws.com/api/v1/health)

## 운영자가 확인할 항목

- **버전과 상태**. CloudFormation의 `ArtifactSha256` 파라미터에서 위 ZIP 해시를 확인한다. S3 키는 `releases/<커밋>/<ZIP SHA-256>/code-release.zip`이다. `/api/v1/health`는 `status=ok`, `backend=spring`, `provider_mode=disconnected`, `location_relay_enabled=false`를 반환한다.
- **저장소와 복구**. 새 버전은 `DRIVEMATE_LAB` 레이블이 붙은 ext4 파일시스템과 EBS 일련번호가 모두 맞아야 시작한다. 정지 중에 만든 암호화 스냅샷으로 복구하려면 원래 서비스와 같은 가용 영역에 별도 볼륨을 만든 뒤 데이터를 확인한다. 이전 버전을 다시 사용할 때도 최신 사용자 데이터가 있는 볼륨을 보존한다. 스냅샷 시점으로 되돌리는 결정은 별도로 한다.
- **배포 설정 확인**. 원본 설치 스크립트를 바꾸면 `python3 infra/aws/academy/release.py sync`로 CloudFormation에 반영하고 `check`로 두 내용과 소스 커밋을 대조한다. 최초 인스턴스에서 빈 EBS의 생성 이력·스냅샷 블록 수를 확인해 파일시스템을 한 번 만들었다. 보존 볼륨용 템플릿은 기존 파일시스템을 요구한다. [CloudFormation 템플릿](../infra/aws/academy/retained-volume-template.json) · [원본 서버 설치 스크립트](../infra/aws/academy/origin-bootstrap.sh)

## 2026년 11월 29일 공개 검증

16:48 KST 기준 CloudFormation 업데이트가 끝났고, 내부 로드밸런서는 대상을 healthy로, VPC Link는 AVAILABLE로 보고했다. 외부 HTTPS 경로에서 받은 웹 파일 37개(22,999,156바이트)는 AWS 빌드와 모두 일치했다. 서버 교체 전후에 확인한 두 합성 계정은 같은 차량 ID를 써도 자신의 차량만 읽었다. 각 계정의 백업 버전 2, 전체 내용과 저장 시각이 교체 후에도 일치했다. 오래된 백업 쓰기는 409, 로그아웃한 토큰은 401이었다. 별도 공개 브라우저에서는 가입·차량 등록 후 빈 세션에서 로그인하고 차량을 가져왔다. 확인을 마친 테스트 계정은 실행 중인 서비스에서 삭제했다. [배포·검증 기록](evidence/2026-11-29/academy-deployment.json)

360px와 1440px에서 가입 전 둘러보기, 유지비 계산과 이 기기 주행 화면을 확인했다. 유지비 계산의 가격 API 호출은 0회였다. 로컬 타입 검사·린트, 단위 테스트 127개, Spring 테스트 101개, 관련 브라우저 테스트 54개를 통과했다. 웹·iOS·Android Expo 내보내기에 성공했다. GPS 시작·일시정지는 브라우저의 위치 에뮬레이션으로 확인했으며 실기기 시험은 남아 있다. [교육용 첫 화면](evidence/2026-11-29/academy-landing-360.png) · [직접 입력한 유지비 결과](evidence/2026-11-29/academy-holding-cost-result-360.png) · [기기 위치 안내](evidence/2026-11-29/academy-local-recording-1440.png)

## 웹 전송과 준비 상태 개선

17:01 KST에 같은 EC2·계정 볼륨·공개 API에서 CloudFormation 업데이트와 대상 상태 healthy를 확인했다. 첫 JavaScript 응답은 gzip 요청에서 1,643,829바이트에서 454,667바이트로 줄었다. 같은 Chromium 프로필의 다음 방문은 캐시에서 읽어 해당 파일의 전송량이 0바이트였다. 콘텐츠 해시가 붙은 성공 자산에 장기 캐시를 사용한다. HTML은 재검증하고 API·인증 오류·누락 자산에는 `no-store`를 보낸다. NLB는 15초 간격과 연속 2회 성공을 사용한다. [아키텍처와 운영 명령](ACADEMY-ARCHITECTURE.md) · [공개 HTTPS·AWS·계정 검증 기록](evidence/2026-11-29/academy-devops.json)
