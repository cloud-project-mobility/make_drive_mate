# DriveMate documentation

교육용 AWS 서비스의 요청 경로와 데이터 보관, 빌드·배포, 비용 및 복구 절차를 확인할 수 있습니다. [AWS Academy 아키텍처](ACADEMY-ARCHITECTURE.md) · [오프라인 PDF](evidence/2026-11-29/DriveMate-Academy-Architecture-20261129.pdf)

- [로컬 실행과 검증](implementations/runtime-verification/README.md)에서 웹·네이티브 세션 복원, 현대 계정별 등록, 위치·DB 변경과 검증 범위를 확인할 수 있습니다.
- [Google Calendar integration](implementations/google-calendar/README.md): current Spring OAuth and read-only event-import contract.
- [Session recovery and expiry](implementations/google-calendar/session-retention.md) for Google and password sign-ins.
- [네이티브 백그라운드 주행](implementations/background-location/README.md): 카카오맵 길안내 중 기록, 권한·저장·중복 누적 방지 계약.
- [Project guide](../README.md): current Spring backend and local execution.
- [Deployment status](../infra/aws/DEPLOYMENT-STATUS.md): dated deployment evidence; verify current resources separately.
- [Validation history](VALIDATION.md): historical test evidence with its original scope.

- [기술 선택과 장단점](TECHNOLOGY-DECISIONS.md)에서 DB·AI·외부 연동의 구현 근거, 측정값과 다음 검증 항목을 확인할 수 있습니다.
