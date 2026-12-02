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
