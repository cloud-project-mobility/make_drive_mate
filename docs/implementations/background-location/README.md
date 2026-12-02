# 사용자가 시작한 백그라운드 주행 기록

사용자가 선택한 흐름은 **출발하기 → 카카오맵 길안내 중 GPS 기록 → 도착 후 주행 마치고 저장**이다. 차량이나 Google 계정을 연결하는 것만으로 위치 기록을 시작하지 않는다. 네이티브 앱의 백그라운드 위치 권한과 실제 작업 시작이 확인된 경우에만 다른 앱으로 이동해도 기록을 유지한다.

## 권한과 표시

- Expo SDK 57의 `expo install expo-task-manager`로 설치한 `~57.0.24`를 사용한다.
- iOS는 `NSLocationAlwaysAndWhenInUseUsageDescription`, `NSLocationWhenInUseUsageDescription`에 한국어 목적을 표시하고 `UIBackgroundModes`에 `location`을 설정한다.
- Android는 `ACCESS_FINE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_LOCATION`과 위치 전경 서비스를 사용한다. 서비스 알림은 DriveMate의 주행 기록과 중단 방법을 안내한다.
- Android 알림 권한도 명시적인 기록 시작 과정에서 요청한다. 알림을 거부해도 위치 권한이 있으면 백그라운드 기록을 사용할 수 있지만, 알림창에서 진행 알림이 보이지 않을 수 있음을 표시한다.
- 위치 권한은 사용자가 출발하거나 기록을 재개할 때 요청한다. Android 11 이상의 배경 위치 요청은 설정 화면을 열 수 있으므로 주행 화면에서 이유와 ‘항상 허용’을 먼저 설명한다.
- 권한 거부, Expo Go 등 지원되지 않는 실행 환경, 서비스 시작 실패는 화면을 보고 있을 때만 기록하는 방식으로 처리하고 이유를 표시한다. 웹도 이 방식을 유지한다.
- `backgroundActive`일 때만 카카오맵 전환 후 기록을 유지한다. 그 외에는 길안내를 열기 전에 일시 정지한다. 일시 정지한 구간이나 유효한 GPS가 없는 구간을 추정 거리로 더하지 않는다.

## 저장과 중단

네이티브 위치 작업은 모듈 최상위에서 등록하고, 사용자가 시작한 주행에만 연결한다. 전경 위치 감시와 백그라운드 작업을 동시에 거리 계산에 사용하지 않는다. 위치 묶음은 계정·주행에 연결된 로컬 작업 기록으로 직렬화하며, 같은 위치 묶음을 반복 전달해도 거리를 다시 더하지 않는다.

저장·취소는 위치 작업 중단과 로컬 저장을 기다린다. 주행 화면은 처리 중 중복 동작을 막고, 저장 완료 뒤에는 최종 저장된 거리·시간을 표시한다. 기록의 차량과 계획은 시작 당시 값을 유지한다. 완료된 주행 ID는 중복 합산하지 않는다. 앱을 여는 것만으로 종료된 위치 작업을 다시 시작하지 않는다.

앱 강제 종료, 기기의 배터리 정책, 위치 서비스 해제는 기록을 중단할 수 있다. Expo 번들 생성이나 브라우저 테스트는 실제 단말의 백그라운드 동작 검증을 대신하지 않는다.

## 검증 범위

설정 introspection에서 iOS 배경 모드·한국어 목적과 Android의 네 가지 권한을 확인했다. `expo install --check`가 통과했다. [설정 검증 결과](../../evidence/google-onboarding/native-background-config.json)는 APK·단말 검증과 구분한다. Android APK 워크플로는 최종 APK의 버전, 배경 위치 권한, `LocationTaskService`의 `foregroundServiceType=location`, 차단한 권한의 부재를 검사한다. 앱 버전은 `1.1.0`, Android 버전 코드는 `7`이다.

[웹 회귀 테스트](../../evidence/google-onboarding/recorder-web-regression.json)는 데스크톱·모바일 30개가 통과했다. 합성 GPS의 일시 정지·재개·미측정 구간 제외·한 번만 저장, 권한 거부, 기기 시간 오류와 저장 재시도, 늦은 비동기 응답을 확인했다. 네이티브 배경 실행 결과로 간주하지 않는다.

[네이티브 기록 로직 테스트](../../evidence/google-onboarding/native-recorder-tests.json)는 25개가 통과했다. 실제 저장·기록 제어 코드를 대상으로 위치·알림 등 플랫폼 API를 모의 처리해 종료·취소·실패 재시도·중복 방지·계정 격리를 확인했다. 실제 기기의 GPS나 전경 서비스가 실행됐다는 의미는 아니다.

[Android 1.1.0 APK 감사](../../evidence/google-onboarding/android-apk-1.1.0.json)는 다운로드 해시, 버전 코드 7, 위치·알림 권한, 위치 전경 서비스, 작업 이름, Google 복귀 경로와 배포 API 주소를 확인했다. 워크플로의 서명·ABI 검사도 통과했다. [Android·iOS 번들 감사](../../evidence/google-onboarding/native-bundle-export.json)는 서버 비밀 값과 소스맵이 포함되지 않았음을 확인한다. 내부 테스트용 APK이며 기기 주행 검증 결과와 구분한다.

최종 제공 파일은 병합된 `main`의 [Android 1.1.0 APK](../../evidence/google-onboarding/android-apk-main-1.1.0.json)다. 버전·권한·API 주소 감사를 통과했고 실제 JavaScript 바이트가 에뮬레이터로 검증한 이전 APK와 완전히 일치한다. APK 전체 파일 해시는 빌드별로 다르며, main APK를 별도로 설치·주행한 결과로 표기하지 않는다.

[Android API 37 에뮬레이터 검증](../../evidence/google-onboarding/native-emulator.json)에서는 APK 1.1.0으로 실제 권한·알림 흐름을 거쳐 HOME 백그라운드 상태에서 합성 GPS 0.18km를 기록했다. 저장 후 위치 서비스가 종료됐고 앱 재시작 뒤에도 기록 1개와 차량 누적 거리가 유지됐다. 실제 카카오맵 실행이나 물리 기기의 주행·배터리 정책 검증은 포함하지 않는다.

실기기에서는 다음 항목을 별도로 확인한다.

1. 출발 전에는 위치 권한 요청과 기록 서비스가 없고, 출발 시 요청 이유가 표시된다.
2. 허용 후 카카오맵 등 다른 앱과 잠금 화면으로 이동해도 작업이 유지되고, 복귀 후 실제 전달된 위치만 거리로 반영된다.
3. 권한 거부 시 전경 기록 안내를 표시하며 앱 전환 시 일시 정지한다.
4. 일시 정지·재개 사이의 미측정 이동은 더하지 않는다. 저장은 차량 누적 거리에 한 번만 반영되고 취소는 반영하지 않는다.
5. 저장·취소 후 위치 작업과 전경 서비스가 종료된다. 앱을 다시 열어도 GPS를 자동 시작하지 않는다.
6. 강제 종료 후 복원, 저장 실패, 늦게 도착한 위치 묶음, 계정 전환이 다른 차량의 기록이나 중복 합산을 만들지 않는다.

검증 결과는 실제 수행한 환경과 합성/실측 여부를 구분해 추가한다. 이 문서 자체는 실기기 통과를 주장하지 않는다.

## 공식 근거

- [Expo SDK 57 Location](https://docs.expo.dev/versions/v57.0.0/sdk/location/): 네이티브 설정, 순차 권한 요청, Android 11 설정 안내, 플랫폼 종료 제약.
- [Expo SDK 57 TaskManager](https://docs.expo.dev/versions/v57.0.0/sdk/task-manager/): 최상위 작업 등록과 Expo Go·웹 제약.
- [Android 알림 런타임 권한](https://developer.android.com/develop/ui/compose/notifications/notification-permission): Android 13 이상에서 전경 서비스 실행 권한과 알림 표시 권한의 차이.
