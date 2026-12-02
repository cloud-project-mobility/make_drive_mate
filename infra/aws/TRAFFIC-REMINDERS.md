# 서울 출발 알림의 교통 재확인

`seoul-traffic-reminders.yaml`은 예정된 경로를 재확인하는 독립 CloudFormation 스택이다. EventBridge Scheduler가 1분마다 Lambda를 호출하면 함수가 DriveMate 운영 API의 `POST /api/v1/web-push/traffic-tick`으로 빈 요청을 보낸다. 어떤 경로를 다시 확인할지는 애플리케이션이 예약된 계획에서 결정한다. Lambda 요청과 로그에는 사용자 계정, 좌표, 목적지, 일정 제목이 담기지 않는다.

- 기본 `ScheduleState`는 `DISABLED`다. 서울 계정에서 배포하고 API에 인증 지문을 반영한 뒤 상태를 `ENABLED`로 업데이트한다.
- Secrets Manager가 64자 트리거 키를 생성한다. 키는 Lambda 내부에서 최대 5분간 캐시하며 고정된 HTTPS 주소의 `X-DriveMate-Trigger` 헤더로만 보낸다. 리디렉션은 따라가지 않는다.
- Lambda 호출 권한을 가진 운영자가 `{"operation":"fingerprint"}`로 동기 호출하면 SHA-256 지문을 얻는다. 서버에는 지문만 설정한다. 별도 함수 URL과 외부 공개 호출 권한은 구성하지 않는다.
- 수동 실행은 `{"operation":"tick"}`으로 호출한다. CloudWatch Logs의 `traffic_tick origin=manual`과 `origin=schedule`로 경로를 구분하고 응답 코드만 기록한다. Lambda와 스케줄러의 지연 재시도는 끈다. 다음 분에 서버에서 아직 필요한 작업을 다시 선택한다.
- 일시 중지는 CloudFormation의 `ScheduleState=DISABLED`로 적용한다. 키 교체 시 스케줄을 멈추고 Lambda 캐시 만료 후 새 지문을 반영하고 수동 검증한 뒤 다시 켠다.
