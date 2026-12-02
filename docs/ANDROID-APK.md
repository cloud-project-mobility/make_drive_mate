# Android 내부 설치용 APK

DriveMate는 Expo 57 / React Native 0.86.3 소스로 Android 앱과 웹 화면을 함께 만듭니다. 이 APK는 JavaScript 화면을 포함하는 `release` 빌드이며, 설치 후 PC나 Metro 개발 서버 없이 실행합니다. 현재 빌드의 API 주소는 `https://d3p5p0ti3es5d7.cloudfront.net`입니다. 아래 날짜별 기록의 주소와 버전은 해당 시점의 결과입니다.

서명은 Expo가 생성한 **내부 테스트용 debug 키**입니다. Play Store 배포용 서명이나 새 개발자 계정을 만들지 않았습니다. APK와 서명 파일은 Git에 올리지 않습니다. 별도 빌드 환경에서 생성한 debug 키가 다르면 기존 앱 위에 업데이트 설치할 수 없으므로, 배포용 앱은 추후 별도의 안전한 서명 키 관리가 필요합니다.

## 2026-12-03 내부 검증 APK

[APK 1.2.0 직접 다운로드](https://github.com/cloud-project-mobility/make_drive_mate/releases/download/v1.2.0-internal-20261203/drivemate-internal-release.apk) · [릴리스와 검증 파일](https://github.com/cloud-project-mobility/make_drive_mate/releases/tag/v1.2.0-internal-20261203) · [성공한 빌드 실행](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/46987199745)

- 소스: `c66a83ff95e90a751747203b1c59fd29e0c14000`, 버전 `1.2.0` / `8`, 크기 85,550,573바이트.
- SHA-256: `4b720b2aac5fa1c23ecb53186f65729e0b420f6d26cb0d50bb667a23814e3c33`. 내려받은 파일과 GitHub 릴리스 자산의 digest가 빌드 요약과 일치했다.
- 서명·패키지·차단/필수 권한·두 ABI·내장 서버 주소 검사는 통과했다. 실제 기기 설치는 이번 빌드에서 수행하지 않았다.
- APK 빌드 직후에는 새 낙찰 DB 객체의 ECS 읽기 권한 승인을 기다렸다. 이후 사용자가 해당 객체 1개의 읽기를 승인했고, 정확히 그 권한만 추가해 확인했다. 앱과 API의 최신 운영 반영 여부는 [배포 실행 기록](https://github.com/cloud-project-mobility/make_drive_mate/actions/workflows/deploy.yml)에서 확인한다. APK 빌드 성공과 서버 배포 성공을 구분한다.

## 빌드 조건

| 항목                 | 설정                                                           |
| -------------------- | -------------------------------------------------------------- |
| 앱 ID / 버전         | `com.cloudprojectmobility.drivemate` / `1.2.0` (versionCode 8) |
| 최소 Android         | API 24 / Android 7.0                                           |
| compile / target SDK | API 36                                                         |
| 포함 ABI             | `arm64-v8a`, `x86_64`                                          |
| 도구                 | Node.js 24, JDK 21, Gradle wrapper 9.3.1                       |
| Android 도구         | Build Tools 36.0.0, NDK 27.1.12297006, CMake 3.22.1            |

일부 네이티브 의존성은 Build Tools 35.0.0도 설치합니다. `app.json`은 화면 위에 표시하는 권한과 외부 저장소 읽기·쓰기 권한을 차단합니다. 위치 측정과 알림은 앱 기능에서 필요한 시점에 사용자 허용을 받습니다.

## 다시 만들기

공개 소스만 있는 작업 폴더에서 실행합니다. API 비밀키, `.env` 파일, 원본 자료, 모델, 계정 비밀번호를 앱 빌드에 넣지 않습니다. Android SDK와 라이선스를 준비하고 `JAVA_HOME` / `ANDROID_HOME`을 해당 설치 경로로 설정합니다.

```bash
npm ci
export EXPO_NO_DOTENV=1
export EXPO_NO_TELEMETRY=1
export CI=1
export EXPO_PUBLIC_API_BASE_URL=https://d3p5p0ti3es5d7.cloudfront.net
npx expo prebuild --platform android --no-install
cd android
./gradlew :app:assembleRelease --no-daemon --max-workers=2 \
  -PreactNativeArchitectures=arm64-v8a,x86_64
```

Windows PowerShell에서는 `export NAME=value` 대신 `$env:NAME='value'`, `./gradlew` 대신 `./gradlew.bat`를 사용합니다. 생성 파일은 `android/app/build/outputs/apk/release/app-release.apk`입니다. 생성된 native 폴더나 debug keystore를 공개 저장소에 추가하지 않습니다.

GitHub [Actions](https://github.com/cloud-project-mobility/make_drive_mate/actions)의 `android-apk.yml` 워크플로도 같은 빌드를 수행합니다. 워크플로 파일 자체의 변경 시 실행하며, 이후 앱 소스 변경분은 `Run workflow`로 명시적으로 빌드합니다. 성공한 실행에서 APK, SHA-256 목록, 빌드 요약을 artifact로 받아 사용하며 보관 기간은 7일입니다. 실행 성공 여부는 해당 Actions 기록으로 확인합니다.

검사에는 Android SDK의 `apksigner verify --verbose`와 `aapt dump badging`, `aapt dump permissions`를 사용합니다. APK의 `assets/index.android.bundle` 존재 및 AWS HTTPS 주소 포함을 확인하고, 압축을 푼 각 항목에 보관된 서버 비밀값의 UTF-8/UTF-16 원문이 없는지도 별도로 대조합니다.

## 2026-11-29 로컬 검증

기준 소스 `34b720410ba3180a34e97cfcba3d2147f8228c14`에 작업 중인 변경을 포함해 Node 24와 잠금 파일의 Expo SDK 57로 검사했다. 격리된 복사본에서 `expo prebuild --platform android --no-install`이 성공했다. 생성된 Gradle 파일의 applicationId는 `com.cloudprojectmobility.drivemate`, release 서명 구성은 `signingConfigs.debug`였다. 생성 manifest에서 정밀·대략 위치 권한, 외부 저장소 읽기·쓰기 및 화면 오버레이 권한 제거 지시 3개를 확인했다.

같은 작업 디렉터리에서 다음 명령으로 Android production Hermes 번들을 내보냈다.

```bash
CI=1 EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 NODE_ENV=production \
EXPO_PUBLIC_API_BASE_URL=https://d2a3l7qimjk3ir.cloudfront.net \
npx --no-install expo export --platform android --max-workers 1 --output-dir .tools/runtime/android-export-final
```

유료 설명 호출의 한도 처리와 공매 정제 결과가 0건일 때의 갱신 표시를 수정한 작업본에서 Metro가 1,541개 모듈을 묶었다. 검증한 앱 소스 커밋은 `9e5b6ab14c2731f9dd0c4f1fa96e08ec8213e418`이다. Android `metadata.json` 버전 0이 참조하는 에셋 41개 모두 크기가 0보다 컸으며, 내보낸 에셋 목록과 일치했다. 번들에서 Hermes 바이트코드 헤더와 위 공개 HTTPS API 주소를 확인했다. `entry-f5e22f14f429fe1ab4ec31f16634c641.hbc`는 3,541,978바이트이며 SHA-256은 `687259ccba27979ad6eb718a832767e9e0f3605c67a8d7358ef4034cd2266442`다.

이 호스트에서 확인한 Java는 17이다. 기존 캐시에 단일 android.jar와 build-tools 35 일부가 있으나, 워크플로가 요구하는 SDK 36·build-tools 36·NDK 27.1·CMake 및 sdkmanager를 갖춘 SDK 경로가 없었다. 이번 로컬 실행에서 서명된 APK·설치·GPS·알림 결과는 얻지 못했다. SDK 라이선스가 준비된 JDK 21 빌드 환경에서 위의 `:app:assembleRelease`와 기존 워크플로의 apksigner/aapt·ABI 검사를 실행해야 한다. [Android SDK 도구와 설치 절차](https://developer.android.com/tools/sdkmanager)

작업 브랜치를 공개해도 되는 경우 팀 저장소의 수동 `Build internal Android APK`에서도 실행할 수 있다. 해당 원격 브랜치가 가리키는 전체 SHA를 먼저 비교하고, `gh workflow run android-apk.yml --ref "$PUBLISHED_BRANCH"`로 그 소스를 지정한다. 작업의 서명·권한·두 ABI 검증과 산출물 업로드가 끝나면 공개 주소가 같은지 확인한다. 기기 설치와 기능 시험은 별도로 진행한다.

## UI 03 빌드와 검증

2026-11-05 KST [UI 03 APK 실행](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/41861259652)의 빌드·검사·산출물 업로드·정리 단계가 모두 성공했습니다. 소스는 `9c50cfc982f7ca0fc8e87213b55a687fbfc37956`이며 당시 UI 03 배포 기록에 해당합니다. 11월 29일 GitHub 재조회에서 실행은 `completed/success`, 남은 artifact는 0개였습니다. 현재 AWS 배포 revision은 별도 확인이 필요합니다.

| 산출물  | 값                                                                 |
| ------- | ------------------------------------------------------------------ |
| 파일    | `drivemate-internal-release.apk`                                   |
| 크기    | 84,127,008바이트, 약 80.2MiB                                       |
| SHA-256 | `7d36a11df66ecb8c9f3569651b0ff3694db0a89ec845b7ab075d04e7e50a77bb` |

다운로드 ZIP의 GitHub 제공 SHA-256·크기와 APK의 빌드 요약을 대조했습니다. 서명, 비디버깅 release 설정, 앱 ID, 최소·대상 SDK, 두 ABI, 차단 권한 제거, 내장 JavaScript와 AWS 주소 검사가 통과했습니다. 압축 내부 1,304개 항목에서 보관된 서버 비밀값의 UTF-8/UTF-16 원문은 검출되지 않았습니다. 이는 검사한 값의 부재 확인이며 모든 형태의 정보 유출 가능성을 보장하는 검사는 아닙니다.

이전 APK와 앱 ID·서명 인증서가 같고 `versionCode`는 둘 다 `1`입니다. 실제 업데이트 설치를 시험한 것은 아닙니다. 새 APK를 실기기나 에뮬레이터에 설치하지 않았으며, 앱에서의 로그인·외부 API·GPS·알림·카카오맵 전환은 별도 확인이 필요합니다. 웹의 실제 상담 호출 성공을 Android 실행 검증으로 대신하지 않습니다. APK와 함께 제공한 `verification.json`, `secret-scan.json`, `signing-comparison.json`에 검사 범위를 기록했습니다.

## 이전 빌드 검증 기록

2026-11-04 [APK 빌드 실행](https://github.com/cloud-project-mobility/make_drive_mate/actions/runs/41839693866)이 성공했습니다. 소스는 `76ae3787a864d373c7ad333efa7a6f56807c5d9e`입니다.

| 산출물  | 값                                                                 |
| ------- | ------------------------------------------------------------------ |
| 파일    | `drivemate-internal-release.apk`                                   |
| 크기    | 84,085,088바이트, 약 80.2MiB                                       |
| SHA-256 | `cb909e2e62ff516f1c0550b6db279885fe7be930eb121078d5c3a1392161c7cd` |

다운로드 후 서명, 비디버깅 release 설정, 앱 ID, SDK·ABI, 권한 제거와 내장 AWS 주소를 확인했습니다. 압축 내부 1,304개 항목에서 보관된 서버 키와 초기 비밀번호의 UTF-8/UTF-16 원문이 검출되지 않았습니다.

Android API 37 x86_64 에뮬레이터에서 인터넷을 끈 뒤 설치·실행했고, 앱 프로세스 유지와 DriveMate 랜딩 화면 렌더링을 확인했습니다. 다만 두 번 모두 Android의 **System UI 응답 지연 경고**가 화면을 덮었습니다. 앱 자체의 크래시 증거는 수집한 제한된 로그에서 관찰되지 않았지만, 경고 없는 첫 화면 확인이 완료된 것으로 기록하지 않습니다. 경고창을 조작하지 않았으며 검증용 에뮬레이터와 ADB를 종료했습니다.

이 결과와 화면 이미지는 APK와 함께 제공하는 `verification.json` 및 검증 폴더에 기록했습니다. 실제 Android 휴대전화에서의 설치, 위치 수신, 알림 및 배터리 동작은 별도 확인이 필요합니다. APK에서 실제 서비스 로그인이나 외부 API 호출, 비밀번호 변경을 수행하지 않았습니다.

## 현재 기능 범위

동일 계정의 다른 기기로 위치를 중계하는 WebSocket 화면은 현재 **웹 전용**입니다. Android APK에 해당 기능을 추가한 것으로 안내하지 않습니다. 카카오 웹 지도 SDK를 네이티브 지도 SDK로 전환하지 않았습니다. 이동 계획의 **카카오맵에서 길안내**는 출발·도착 좌표가 있으면 카카오맵 자동차 경로를 열고, 좌표가 없으면 목적지 검색으로 연결합니다. DriveMate 내부의 음성·회전 안내는 제공하지 않습니다. 현대 차량 정보는 연결 준비 단계이며 실차 API 구현·차량 동의·실검증은 미완료입니다.

## 설치·접속

1. 검토할 앱 소스 SHA로 새 빌드를 실행하고, 성공한 실행의 보관 기간 안에 artifact ZIP을 내려받습니다. APK를 추출해 파일 해시를 빌드 요약과 대조합니다.
2. APK를 Android 휴대전화에 복사해 엽니다. 운영체제에서 별도 설치 허용을 요청하면 사용자가 직접 판단해 설정합니다.
3. 처음에는 **계정 만들기 → 내 차 등록**으로 진행합니다. 예시 차량으로 둘러보기를 시작했다면 **로그인 및 설정**에서 로그인·가입할 수 있습니다. 소유자 계정의 최초 비밀번호는 [계정 접근 안내](ACCOUNT-ACCESS.md)에 따라 사용자가 나중에 직접 설정합니다.

### 승인된 기기에서의 기능 확인

빌드 요약의 전체 소스 SHA와 공개 API 주소, APK SHA-256, 기기 모델·Android 버전, 시험 시각을 기록합니다. 전용 시험 계정으로 다음 순서대로 실행하고 결과는 기기와 에뮬레이터별로 기록합니다.

1. 로그인해 차량을 저장하고 앱을 다시 열어 재로그인한 뒤 같은 차량을 조회합니다.
2. 내 차의 실제 분석에서 현재·6·12개월 조건과 근거를 확인합니다. 서버에 모델이 준비되지 않았으면 화면의 준비 상태를 기록합니다.
3. 같은 차량으로 포그라운드 주행을 시작·일시정지·재개·종료해 거리가 한 번만 합산되는지 봅니다. 위치 권한을 거절한 경우에도 수동 경로를 확인합니다. 에뮬레이터에 입력한 좌표는 합성으로 표시합니다.
4. 가까운 시각의 시험용 출발 알림을 허용 상태에서 확인합니다. 별도 일정을 취소한 뒤 원래 발화 시각에 알림이 오는지도 기록합니다.

USB 디버깅을 승인한 시험 기기에서 설치할 때는 아래와 같이 대상을 명시합니다. 셸 변수는 해당 기기의 값으로 설정합니다. 업데이트 설치가 서명 충돌로 실패하면 기존 계정 자료를 지우지 말고 빈 시험 기기를 사용합니다. [Android Debug Bridge](https://developer.android.com/tools/adb)

```sh
adb devices -l
adb -s "$DEVICE_SERIAL" install -r "$VERIFIED_APK"
```

앱을 열고 재현 직전에 아래 명령을 실행합니다. `PRIVATE_LOG_DIR`은 저장소 밖의 본인 전용 폴더이며, 앱 재시작 뒤에는 PID를 다시 읽습니다. Ctrl+C로 중지하고 공유본에는 시각·오류 유형·재현 동작만 옮깁니다. [Android 로그 필터](https://developer.android.com/tools/logcat)

```sh
APP_PID=$(adb -s "$DEVICE_SERIAL" shell pidof -s com.cloudprojectmobility.drivemate | tr -d '\r')
if [ -n "$APP_PID" ]; then
  (umask 077; adb -s "$DEVICE_SERIAL" logcat --pid="$APP_PID" -T 1 -v threadtime 'AndroidRuntime:E' 'ReactNativeJS:E' '*:S' > "$PRIVATE_LOG_DIR/drivemate-$APP_PID-errors.log")
fi
```

공식 참고: [Expo APK](https://docs.expo.dev/build-reference/apk/), [Expo 로컬 배포 빌드](https://docs.expo.dev/guides/local-app-production/), [Android SDK 도구](https://developer.android.com/tools/sdkmanager), [Android 빌드 JDK](https://developer.android.com/build/jdks).
