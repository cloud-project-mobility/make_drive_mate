# 운영 스키마 변경

운영 컨테이너는 `SPRING_SQL_INIT_MODE=never`를 유지한다. `schema.sql`은 신규 DB와 테스트 초기화용이며 기존 RDS에 새 테이블을 자동으로 추가하지 않는다. 스키마를 사용하는 새 애플리케이션을 배포하기 전에 해당 변경의 명시적 마이그레이션을 적용하고 검증한다. 자동 ECS rollout의 rollback은 데이터베이스 스키마를 되돌리지 않는다.

## 차량 출시 스펙 테이블

`migrate_launch_specs.py`는 `public.vehicle_launch_specs`만 `CREATE TABLE IF NOT EXISTS`로 추가한다. 기존 `vehicle_catalog`가 있어야 하며 계정·로그인·Calendar 레코드를 읽거나 수정하지 않는다. 열의 타입/길이/필수 여부와 PK/FK가 다르면 실패한다. 같은 연결에서 재실행해 멱등성도 검증하고 SQL 본문의 SHA256을 출력한다. PostgreSQL 18의 `pg_constraint`에는 NOT NULL도 포함되므로 필수 여부는 `information_schema.columns`에서 확인하고 나머지 제약을 별도로 비교한다. [공식 카탈로그 문서](https://www.postgresql.org/docs/18/catalog-pg-constraint.html)

실행 환경은 다음 세 값만 필요하다.

- `AWS_REGION`: 운영 RDS 리전.
- `DRIVEMATE_DB_HOST`: 해당 리전의 운영 RDS 호스트.
- `DRIVEMATE_DB_PASSWORD`: ECS Secrets Manager 주입으로 받은 기존 앱 DB 비밀번호.

DB 이름과 역할은 각각 `drivemate`, `drivemate_app`으로 고정한다. 관리자 Secret이나 새 IAM task 역할은 필요하지 않다. RDS CA 파일 `/etc/drivemate/rds-global-bundle.pem`을 사용해 TLS 호스트를 검증한다. lock timeout은 5초, statement timeout은 30초다.

전용 일회성 Fargate task에 안정된 애플리케이션 이미지와 기존 execution role/운영 네트워크를 사용한다. container의 entryPoint는 `/opt/drivemate/venv/bin/python -c`, command는 검토한 이 파일의 UTF-8 본문으로 지정한다. 환경에는 위 두 비밀이 아닌 값, secrets에는 DB 비밀번호 한 필드만 전달한다. API/nginx 서비스를 갱신하거나 전체 runtime 설정을 복사하지 않는다. 이 파일은 표준 code-only 이미지에 자동 포함되지 않으므로 존재하지 않는 이미지 내부 파일 경로로 실행하지 않는다.

성공 기준은 task exit 0, 출력의 `verified=true` 및 `repeat_verified=true`, 예상 `schema_sha256` 일치다. 실패 출력은 예외 종류와 이 파일에서 정의한 정적 검증 코드만 남기며 드라이버의 연결 정보나 SQL diagnostics를 출력하지 않는다. 성공 뒤 일회성 task definition을 deregister하고 기존 서비스와 공개 health가 유지되는지 확인한다. 배포 증거는 `docs/evidence/google-onboarding/launch-specs-migration.json`에 기록한다.

```bash
python -m unittest discover -s infra/aws -p test_migrate_launch_specs.py -v
```

이 마이그레이션은 공개 스펙 테이블의 추가만 다룬다. 다른 schema 변경은 해당 변경의 데이터 보존과 이전 애플리케이션 호환성을 별도로 검증한 마이그레이션으로 수행한다.

## 웹 푸시 출발 알림

서울 운영 DB에 `infra/aws/migrate_web_push.py`를 위와 같은 단발성 Fargate 태스크로 실행한다. `web_push_identity`에는 알림 발송용 VAPID 키 한 쌍을 보관하고 `web_drive_reminders`에는 기기별 예약을 보관한다. 경로가 있는 계획은 선택 열 `route_plan`을 사용한다. `web_drive_due_idx`는 발송할 예약을 시간순으로 조회하는 인덱스다. 마이그레이션은 예약과 키 값을 조회하지 않는다.

태스크는 한 트랜잭션에서 두 테이블과 인덱스를 추가한 뒤 열·필수 여부·PK·계정 FK·기기별 고유 제약·인덱스를 확인한다. 완료된 DB에 같은 검증을 한 번 더 실행한다. 로그에서 `verified`, `repeat_verified`가 모두 `true`이고 태스크 종료 코드가 0인지 확인한다. 마지막으로 알림 권한을 허용한 테스트 계정에서 웹 푸시 발송과 주행 열기를 확인한다.


## 로그인 세션 만료 인덱스

신규 DB에는 `schema.sql`이 `sessions_expires_at_idx`를 만든다. 기존 RDS에서는 앱 DB 역할로 별도 트랜잭션 밖에서 다음 문장을 실행한다. 기존 로그인 데이터와 세션 만료 정책은 인덱스 생성 전후에 동일하다. 운영 롤아웃에는 로그인 관련 새 열이 필요하지 않다.

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS sessions_expires_at_idx ON public.sessions (expires_at);
SELECT pg_get_indexdef(indexrelid), indisready, indisvalid
FROM pg_index
WHERE indexrelid = to_regclass('public.sessions_expires_at_idx')
  AND indrelid = 'public.sessions'::regclass;
```

결과가 `btree (expires_at)`이고 두 상태 값이 모두 true인지 확인한다. 빌드 중단으로 생긴 무효 인덱스는 재실행 전 점검한다.
