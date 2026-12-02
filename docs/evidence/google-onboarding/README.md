# Google 온보딩 브라우저 검증 화면

2026-12-02, Playwright Chromium 데스크톱 1440×1000 / 모바일 390×844. `tests/e2e/google-onboarding.spec.ts`의 명시적인 합성 Google·Hyundai·Calendar·Kakao·ML 경계 응답으로 검증했다. 실제 개인 계정, Google 동의 성공, Hyundai 실차 또는 Kakao 호출을 증명하는 화면이 아니다.

- Google 이름·이메일 표시, 허용된 Mock의 2016 아반떼 AD 이미지와 100,000km, 기존 ML 요청 입력값 유지.
- Calendar 일정 자동 읽기, 원래 일정 시각과 장소 유지, 장소 검색 좌표와 경로 입력 확인, 27분·2.2km 계획 저장.
- 별도 취소·로그아웃 후 지연 응답 무시 검증은 같은 spec의 PC·모바일 4개 테스트에서 통과했다.
- 실제 `window.open`으로 연 팝업의 Google 요청만 합성 HTML로 응답했다. 팝업 함수를 가짜로 대체하지 않았으며 브라우저 탐색/빈 텍스트 경고가 없는지 검사했다.

외부 HTTP 차단을 적용한 최종 성공 흐름 2개는 34.8초에 통과했다. 취소·지연 Calendar 4개는 앞선 실행에서 모두 통과했다.

기존 회귀 검증도 PC·모바일 합계 14개가 2.3분에 통과했다: 차량 사진·출처·폭 4개, Calendar 시간·종일·장소 및 세션 철회 6개, 일반 계정 수동 온보딩 4개. Spring Mock 모드의 로컬 메모리 DB를 사용했고 종료했다. 공통 `localNetworkOnly.ts`가 합성 응답으로 처리되지 않은 외부 HTTP 요청을 차단하므로 공개 SDK 키가 번들에 있더라도 실제 Google·Kakao로 요청하지 않는다.
