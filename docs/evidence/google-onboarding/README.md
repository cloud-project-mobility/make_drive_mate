# Google 로그인과 현대 공식 SAMPLE 수동 등록 검증

2026-12-02 최신 동작을 Playwright Chromium 데스크톱 1440×1000 / 모바일 390×844에서 검증했다. Google·Hyundai·Calendar·Kakao·ML 응답은 명시적인 합성 fixture다. 브라우저 테스트와 아래 스크린샷은 실제 개인 계정 동의나 현대 실차 조회의 증거가 아니다.

- Google 로그인 직후 Hyundai 요청 0회, 빈 차량 목록을 확인했다. 차량 등록 첫 화면은 `현대 계정 연동` / `수기로 작성` 두 선택지다 (`*-google-vehicle-options.png`).
- 현대 버튼에서 공식 SAMPLE 형식의 응답을 미리 보기로 불러왔다. 미리 보기는 차량을 저장하지 않으며, API 누적거리는 직접 수정할 수 없다 (`*-google-official-sample-preview.png`).
- 별명과 누락된 차종·연식·연료는 사용자가 입력하고 명시적으로 저장한다. 2016 아반떼 AD 사진은 사용자가 고른 카탈로그 항목이다. **100,000km는 이 테스트 fixture 값이며 실제 SAMPLE API 응답 캡처가 아니다** (`*-google-manual-sample-avante-ad.png`).
- 저장된 입력은 기존 ML 분석 요청으로 전달된다. Calendar 일정은 화면 진입 시 읽고 원래 시각·장소를 유지하며, 합성 Kakao 좌표와 27분·2.2km 경로를 사용해 계획을 저장했다 (`*-google-calendar-kakao-plan.png`).
- Google 이름·이메일 표시 (`*-google-profile.png`), 로그인 취소 뒤 늦게 온 세션 무시, 로그아웃 뒤 늦은 Calendar 응답 무시도 확인했다.
- 실제 `window.open` 팝업의 Google 요청만 합성 HTML로 응답했다. 팝업 함수를 가짜로 대체하지 않았으며 브라우저 탐색/빈 텍스트 경고가 없는지 검사했다. 처리하지 않은 외부 HTTP는 차단한다.

검증 결과: `google-onboarding.spec.ts`, `onboarding.spec.ts`, `vehicle-catalog.spec.ts`의 PC·모바일 26개 고유 사례가 모두 통과했다. 합성/로컬 화면 22개는 1.4분, 별도 H2 메모리 Spring 서버를 사용하는 차량 저장·새 브라우저 가져오기·계정 분리 4개는 41.8초에 통과했다. 화면 증거 확보용 성공 흐름 2개 재실행은 33.3초에 통과했다. 백엔드 전체 136개 테스트도 실패·건너뜀 없이 통과했다.

`deployed-api.json`은 별도의 실제 배포 API 검증을 기록한다. 새 공식 SAMPLE 화면 배포 전 서버에 대한 Google 쿠키 전달·잘못된 콜백 거부와 앞서 확인된 제한된 API 점검 결과를 구분했다. 실제 사용자가 확인한 Google 로그인 성공과 이전 Mock 이미지 표시도 출처를 구분해 기록했으며, 실제 Calendar 일정 접근 성공은 아직 주장하지 않는다.

## 이전 동작의 역사적 화면

`desktop-google-mock-avante-ad.png`, `mobile-google-mock-avante-ad.png`는 이전 자동 합성 Mock 등록 구현의 화면이다. 현재 동작을 나타내지 않으며 새 수동 공식 SAMPLE 흐름으로 대체되었다. 기존 차량 기록은 새 흐름으로 전환하면서 자동 삭제하거나 덮어쓰지 않는다.
