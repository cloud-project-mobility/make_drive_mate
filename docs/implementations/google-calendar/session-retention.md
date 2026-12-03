# Google 로그인 유지 수정 — version1

## 증상과 확인한 원인

APK에서 Google 인증을 완료해도 앱 프로세스를 종료하고 다시 실행하면 로그인 화면으로 돌아갔다. `BackendProvider`가 DriveMate 세션을 React state/ref에만 보관했고, 앱 시작 시 세션을 읽는 네이티브 저장소가 없었다. 서버 기본 세션도 12시간이었다. 웹의 기존 복원은 푸시 알림 클릭 영수증이 있을 때만 동작했으므로 일반 재방문을 처리하지 못했다.

JWT가 없어서 생긴 문제는 아니다. 기존 서버는 무작위 256비트 bearer의 SHA-256 해시를 DB에 저장해 요청마다 계정·만료·폐기 여부를 확인한다. Google ID token의 JWT 검증은 별도로 이미 구현되어 있다. 이번 수정은 기존 세션 모델을 유지하면서 저장과 복원 수명주기를 연결한다.

## 변경한 동작

| 단계               | 변경                                                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Google 로그인 완료 | 검증된 Google 세션만 `/auth/session/remember`로 유지 설정                                                                         |
| Android/iOS 저장   | Expo SDK 57 호환 `expo-secure-store` 57.0.4. 서버 URL과 DriveMate bearer만 저장. 프로필·Google token·비밀번호 제외                |
| 웹 저장            | 같은 출처의 `HttpOnly; Secure; SameSite=Lax` 쿠키, `/api/v1/auth/session` 경로. localStorage에는 비밀값 없는 로그아웃 표시만 저장 |
| 앱 재실행          | 저장 정보를 읽고 `/auth/session/resume`로 검증한 뒤 해당 계정 차고 복원. 확인 전에는 로딩 표시                                    |
| 갱신               | 앱 활성화·네트워크 복구·만료 5분 전 확인. 유효하면 7일 미사용 기한 갱신. 최초 설정의 30일 절대 기한은 변경 불가                   |
| 연결 실패          | 저장된 로그인 유지, 확인 재시도 제공. 네트워크 오류를 401 세션 만료로 처리하지 않음                                               |
| 로그아웃·401       | 저장 정보를 해제하고 서버 세션 폐기. 웹 오프라인 로그아웃도 로컬 표시로 이후 자동 복원 차단                                       |
| 계정 전환          | 저장 작업 직렬화와 generation 검사로 취소·로그아웃 뒤 늦은 결과 반영 방지. 다른 탭에서 바뀐 계정을 현재 화면에 자동 덮어쓰지 않음 |

비밀번호 로그인은 기존 12시간/메모리 보관 계약을 유지한다. 서로 다른 출처의 개발용 웹 API에는 로그인 유지 쿠키를 보내지 않는다. Google 로그인은 여전히 차량을 자동 등록하지 않는다.

## 서버와 클라이언트 구현

- `Store.persistentGoogleSession`: 세션 행 잠금 안에서 기존 인증 제공자, 현재 만료, 고정 절대 기한과 Google identity를 확인한다. `persistent_expires_at`은 첫 설정 때 한 번만 지정한다. 반복 remember 호출로 기한을 초기화할 수 없다. 기존 로그아웃·비밀번호 변경·계정 삭제의 세션 폐기 경로를 재사용한다.
- `PersistentSessionController`: 웹 복원은 JSON POST와 설정된 Google callback의 정확한 Origin을 요구한다. 일반 API는 쿠키로 인증하지 않고 기존 Authorization 헤더를 사용한다. 성공 응답은 `no-store`다.
- `SessionPersistence`: 저장 매체와 정책을 분리해 실제 네이티브 어댑터와 웹 어댑터가 같은 취소·검증 로직을 사용한다. 저장된 서버 주소가 다르면 bearer를 보내지 않는다. 401/unauthorized만 영구 복원 실패로 처리한다.
- `BackendProvider`: 차고 선택이 끝난 후 유효한 세션을 반영한다. 이미 로그인한 계정과 다른 복원 결과를 거절한다. 유지 설정에 실패하면 현재 로그인은 계속 쓸 수 있고 유지 실패를 안내한다.
- 네이티브 기본 API fallback도 현재 서울 배포 origin으로 맞췄다.

## 선택 이유와 한계

첫 번째 문제는 인증 정보가 재시작을 넘겨 보존되지 않는 것이었다. JWT 전환이나 별도 refresh-token 테이블·서명키 운영을 추가하지 않고 기존 DB 세션의 폐기 기능을 활용했다. 서버 행 잠금은 갱신과 삭제의 경합을 처리한다. 변경은 기존 세션에 nullable 열 하나를 추가하므로 이전 앱/서버의 세션 형식을 유지한다.

이 방식은 장기 bearer를 안전한 저장소에 보관하는 세션 방식이며 access/refresh token 분리·회전 방식은 아니다. bearer가 유출되면 만료 또는 폐기 전까지 사용할 수 있어 보안 저장소, 웹 HttpOnly, 7일 미사용 및 30일 절대 만료를 함께 적용했다. 매 요청 DB 조회를 이미 수행하는 규모에서는 단순성과 즉시 폐기가 적절하다고 판단했다. 네이티브 의존성을 추가했으므로 기존 APK에는 웹 배포만으로 적용되지 않고 새 빌드가 필요하다.

## 검증

서버의 `PersistentSessionTest`, `GoogleLoginTests`, `GoogleLoginApiTest`: **16개 통과**. 기한 갱신·절대 기한 보존, 로그아웃/삭제/identity 해제 뒤 재사용 차단, 비밀번호 세션 승격 거절, HttpOnly/Secure 쿠키, 잘못된 Origin·JSON 외 요청 차단을 확인했다.

로컬 `npm run check`: TypeScript·ESLint 및 프런트 테스트 **187개 통과**. SDK 호환성 검사, 웹 export와 Android Hermes bundle export도 성공했다. 데스크톱·모바일 Chromium에서 재실행, 오프라인 재시도, 폐기된 세션, 푸시 목적지 복원 **8개 통과**.

[PR #27](https://github.com/cloud-project-mobility/make_drive_mate/pull/27)의 [전체 CI](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/47004316100)는 **성공**했다. 검사한 코드 커밋은 `d6a1e02091f94144179eb0b5402de852b84fac24`다.

| 검사                          |    통과 |
| ----------------------------- | ------: |
| Spring 서버                   |     151 |
| Python·데이터·배포 어댑터     |     257 |
| 프런트 도메인·세션            |     187 |
| 배포 워크플로 검사            |       4 |
| 데스크톱/모바일 전체 브라우저 | 85 + 85 |
| 별도 계정 전환 브라우저       |   4 + 4 |

브라우저 검사는 합계 **178개**, 실패·건너뛰기 없이 통과했다. 기존 비밀번호 계정 fixture도 시작 시 세션 복원 요청 1회를 명시적으로 검사하며, 저장된 로그인 없음(401) 이후 가입·로그인·비밀번호 변경·로그아웃 동작을 확인한다. [검증 집계 JSON](../../evidence/session-retention-20261203/results.json).

브라우저의 Google/Calendar/Hyundai 응답은 합성 fixture이고 실제 Google 동의나 Android/iOS 강제 종료 후 복원 실기기 검증을 대신하지 않는다. 이 결과는 `version1` 브랜치 검증이며 운영 배포나 새 APK 배포 완료를 뜻하지 않는다.

참고: [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/), [Google OpenID Connect](https://developers.google.com/identity/openid-connect).
