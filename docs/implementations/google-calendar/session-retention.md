# 로그인 복원과 만료

| 로그인 방법 | 만료 | 복원 |
| --- | --- | --- |
| Google | 인증된 API 사용 또는 복원 후 7일, 로그인 시각부터 최대 30일 | 같은 서버에 기존 세션을 확인한다. 30일 기한은 갱신할 수 없다. |
| 비밀번호 | 발급 시 설정한 시각까지, `DRIVEMATE_SESSION_HOURS` 기본 12시간 | 다시 열거나 Google 계정을 연결해도 기한은 그대로다. |

서버는 기존 bearer 해시와 세션별 인증 제공자를 사용한다. 새 Google 세션의 bearer는 256비트 무작위 값에 고정 만료 시각을 붙인다. DB는 전체 bearer의 해시가 일치해야 인증하며 `sessions.expires_at`에는 미사용 기한과 최종 기한 중 빠른 시각을 기록한다. 이전 버전에서 발급한 Google 세션은 발급 시각을 역산하지 않고 원래 기한에 만료한다. 다음 로그인부터 새 정책을 적용한다. 만료·로그아웃·계정 삭제 후 복원은 401을 반환한다. 위치 중계의 주기적인 서버 검사는 만료를 연장하지 않는다.

`POST /api/v1/auth/session/resume` 응답의 `expires_at`은 현재 유효 기한이다. 새 Google 세션의 `absolute_expires_at`은 처음 정한 최종 기한이다. 웹은 `/auth/session/bind`가 설정하는 HttpOnly·SameSite=Strict 쿠키와 별도로 저장한 proof를 함께 보내고, 네이티브는 Expo SecureStore의 bearer를 보낸다. 서버가 계정을 확인한 뒤 차고를 연다. 연결 실패 시 사용자는 저장된 로그인을 다시 확인할 수 있다.

운영 ECS가 스키마 자동 초기화를 끄므로, 기존 테이블의 해시와 만료 열을 그대로 사용한다. 브라우저 쿠키에는 기존과 같은 22글자의 무작위 접두사만 넣는다. 두 클라이언트는 동일한 복원 API를 사용한다. 자세한 플랫폼별 저장 방식은 [런타임 검증](../runtime-verification/README.md)에 있다. [초기 독립 브랜치 검증 기록](../../evidence/session-retention-20261203/results.json)은 원래 PR #27 구현을 대상으로 했다.
