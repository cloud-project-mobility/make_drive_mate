# Google 계정별 현대 Mock 차량

이 기능은 서버에서 허용한 Google 계정에 **직접 만든 2016 아반떼 AD 가솔린 차량** 한 대를 연결합니다. 현대 실차 OAuth 연결과 현대 공식 Sample API 호출은 수행하지 않습니다. 차량과 상태의 출처는 `hyundai_mock`, `is_mock: true`, `is_sample: false`, `live_verified: false`입니다.

## 계정 제한

서버 런타임의 `DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS`에 허용할 Google 이메일을 쉼표로 구분해 설정합니다. 기본값이 비어 있으면 모든 계정에 닫힙니다. 실제 이메일은 공개 코드·문서나 프런트엔드 환경 변수에 넣지 않습니다. 운영에서는 Secrets Manager에서 API 컨테이너에 주입합니다.

서버가 검증한 Google 로그인 세션의 `auth_provider=google`, `google_sub`, 이메일을 모두 확인합니다. 이메일·차량·소유자를 요청 본문으로 지정할 수 없습니다. 같은 이메일의 기존 비밀번호 계정이 Google에 연결되어 있어도 **비밀번호로 로그인한 세션은 허용되지 않습니다**.

## API

| 요청                                       | 의미                                                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/vehicles/hyundai-mock/status` | 현재 로그인 세션의 `eligible`, 저장 여부 `connected`, 명시적인 Mock 안내. 비허용 계정에는 다른 계정의 저장 상태를 공개하지 않음 |
| `POST /api/v1/vehicles/hyundai-mock`       | 본문·쿼리 없는 요청. 현재 계정에 Mock 차량을 한 번 생성하거나 이미 저장된 차량 반환                                             |
| `GET /api/v1/vehicles/hyundai-mock`        | 현재 계정의 저장된 Mock 차량 및 합성 상태 반환                                                                                  |

초기 차량은 `modelYear=2016`, `manufacturer=현대`, `modelName=아반떼`, `fuel=휘발유`, `powertrain=ICE`, `odometerKm=100000`, `catalogId=avante-ad-2016`입니다. 일반 계정 차량 API에 저장되므로 기존 차고·가격 분석·AI 상담의 차량 입력을 사용할 수 있습니다. 모델 파일이나 실제 분석 결과를 새로 만들거나 가격 응답을 위조하지 않습니다. 실제 가격 제공 여부는 배포된 모델과 분석 서비스의 기존 지원 범위 판단에 따릅니다.

재요청은 등록 ID, 사용자가 고친 이름·누적거리·차량 정보, 생성 날짜를 유지합니다. 기존 등록 차량은 덮어쓰지 않습니다. 계정 행 잠금과 기존 계정당 3대 제한을 사용하며 동시 요청으로 같은 계정에 중복 Mock 차량을 만들지 않습니다. 차량 삭제 시 Mock 상태도 외래 키로 삭제됩니다. `initial_odometer_km`은 최초 합성 설정값이며 이후 주행기록의 누적거리를 되돌리는 값이 아닙니다.

## 운영과 개발 구분

- 운영 `DRIVEMATE_PROVIDER_MODE=live`에서 허용된 Google 계정의 `/vehicles/status`는 이 계정의 저장된 Mock 상태만 반환합니다.
- 다른 운영 계정은 아직 구현되지 않은 현대 실차 조회에 `provider_not_configured`를 받습니다. 다른 계정에 합성 차량을 대신 반환하지 않습니다.
- 현대 **공식 Sample** 저장 API는 명시적 개발 모드 `DRIVEMATE_PROVIDER_MODE=mock`에서만 유지하며, 허용된 Mock 전용 Google 세션에서는 이 API도 차단합니다.
- 합성 차량 도입 자체로 GPS, 실제 차량 동의, AI 유료 요청 또는 캘린더 일정 가져오기를 실행하지 않습니다.

## 2016년형 사진 출처

2016년형 AD 사진을 2023년형 CN7 사진과 별도로 연결했습니다. [Wikimedia Commons 원본](<https://commons.wikimedia.org/wiki/File:2016_Hyundai_Avante_AD_(Elantra)_1.6_GDi_(1).jpg>)은 작성자 **Avante2025**가 2016 아반떼 AD 1.6 GDi로 명시한 2025년 촬영 사진이며 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)으로 제공됩니다. 원본 JPEG를 변경 없이 포함했고 배경을 제거하지 않았습니다. 사진은 차종 참고용이며 실제 사용자 차량이나 Mock 데이터가 촬영된 차량임을 의미하지 않습니다. 출처·작성자·라이선스와 이 설명은 앱/서버 카탈로그에도 보존합니다.

## 검증 범위

`HyundaiMockApiTest`는 허용된 Google 세션과 같은 이메일의 비밀번호 세션 구분, 다른 계정 접근 거부, 요청 데이터 주입 거부, 차량·계정 격리, 거리 보존, 동시 최초 가져오기, 차량 한도, 삭제와 세션 폐기, 운영 공식 Sample 차단, 미구현 실차 오류를 검사합니다. 외부 Google 또는 현대 실차 로그인 성공을 뜻하는 테스트는 아닙니다.
