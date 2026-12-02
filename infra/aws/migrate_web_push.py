"""Add and verify the DriveMate Web Push tables using the existing PostgreSQL app role."""
import hashlib
import json
import os
import re
import sys

MIGRATION = "20261203_web_drive_reminders"
DDL = """CREATE TABLE IF NOT EXISTS public.web_push_identity (
  id INTEGER PRIMARY KEY, public_key VARCHAR(100) NOT NULL, private_key VARCHAR(64) NOT NULL
);
CREATE TABLE IF NOT EXISTS public.web_drive_reminders (
  token VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  device VARCHAR(36) NOT NULL, reminder_id VARCHAR(400) NOT NULL,
  kind VARCHAR(12) NOT NULL, title VARCHAR(200) NOT NULL, destination VARCHAR(160) NOT NULL,
  event_at BIGINT NOT NULL, due_at BIGINT NOT NULL,
  endpoint VARCHAR(2048) NOT NULL, public_key VARCHAR(100) NOT NULL, auth_key VARCHAR(32) NOT NULL,
  UNIQUE (user_id,device,reminder_id)
);
ALTER TABLE public.web_drive_reminders ADD COLUMN IF NOT EXISTS route_plan TEXT;
CREATE INDEX IF NOT EXISTS web_drive_due_idx ON public.web_drive_reminders(due_at);"""

# pg_catalog.format_type includes the declared length for varchar columns.
EXPECTED = {
    "web_push_identity": {
        "id": "integer", "public_key": "character varying(100)", "private_key": "character varying(64)",
    },
    "web_drive_reminders": {
        "token": "character varying(36)", "user_id": "character varying(36)", "device": "character varying(36)",
        "reminder_id": "character varying(400)", "kind": "character varying(12)", "title": "character varying(200)",
        "destination": "character varying(160)", "event_at": "bigint", "due_at": "bigint",
        "endpoint": "character varying(2048)", "public_key": "character varying(100)", "auth_key": "character varying(32)",
        "route_plan": "text",
    },
}
CONSTRAINTS = {
    "web_push_identity": {"PRIMARY KEY (id)"},
    "web_drive_reminders": {
        "PRIMARY KEY (token)", "FOREIGN KEY (user_id) REFERENCES accounts(id) ON DELETE CASCADE",
        "UNIQUE (user_id, device, reminder_id)",
    },
}


class MigrationError(ValueError):
    """Static diagnostic code safe to emit in task logs."""


def settings():
    host = os.environ["DRIVEMATE_DB_HOST"]
    if os.environ.get("AWS_REGION") != "ap-northeast-2" or not re.fullmatch(
            r"[a-z0-9-]+\.[a-z0-9]+\.ap-northeast-2\.rds\.amazonaws\.com", host):
        raise MigrationError("unexpected_rds_host")
    return dict(host=host, dbname="drivemate", user="drivemate_app",
                password=os.environ["DRIVEMATE_DB_PASSWORD"], sslmode="verify-full",
                sslrootcert="/etc/drivemate/rds-global-bundle.pem", connect_timeout=15, autocommit=True)


def migrate(db):
    with db.transaction():
        db.execute("SET LOCAL search_path = pg_catalog, public")
        db.execute("SET LOCAL lock_timeout = '5s'")
        db.execute("SET LOCAL statement_timeout = '30s'")
        if db.execute("SELECT current_database(), current_user").fetchone() != ("drivemate", "drivemate_app"):
            raise MigrationError("unexpected_database_or_role")
        db.execute("SELECT pg_advisory_xact_lock(20261203,817002)")
        if not db.execute("SELECT to_regclass('public.accounts') IS NOT NULL").fetchone()[0]:
            raise MigrationError("accounts_missing")
        for statement in DDL.split(";"):
            if statement.strip():
                db.execute(statement)
        for table, expected in EXPECTED.items():
            relation = "public." + table
            columns = db.execute("""
                SELECT attname, format_type(atttypid,atttypmod), attnotnull FROM pg_attribute
                WHERE attrelid=%s::regclass AND attnum>0 AND NOT attisdropped
            """, (relation,)).fetchall()
            if {name: (kind, required) for name, kind, required in columns} != {
                    name: (kind, name != "route_plan") for name, kind in expected.items()}:
                raise MigrationError("unexpected_columns_" + table)
            constraints = db.execute("""
                SELECT pg_get_constraintdef(oid) FROM pg_constraint
                WHERE conrelid=%s::regclass AND contype <> 'n' AND convalidated
            """, (relation,)).fetchall()
            if {item[0] for item in constraints} != CONSTRAINTS[table]:
                raise MigrationError("unexpected_constraints_" + table)
        index = db.execute("""
            SELECT pg_get_indexdef(indexrelid) FROM pg_index
            WHERE indexrelid=to_regclass('public.web_drive_due_idx') AND
                  indrelid='public.web_drive_reminders'::regclass AND indisvalid AND indisready
        """).fetchone()
        if index != ("CREATE INDEX web_drive_due_idx ON public.web_drive_reminders USING btree (due_at)",):
            raise MigrationError("unexpected_due_index")


def main():
    try:
        import psycopg
        with psycopg.connect(**settings()) as db:
            migrate(db)
            migrate(db)
        print(json.dumps({"migration": MIGRATION, "verified": True, "repeat_verified": True,
                          "schema_sha256": hashlib.sha256(DDL.encode()).hexdigest()}))
        return 0
    except Exception as exc:
        # Driver exception messages can contain connection details.
        result = {"migration": MIGRATION, "verified": False, "error_type": type(exc).__name__}
        if isinstance(exc, MigrationError):
            result["validation_code"] = str(exc)
        print(json.dumps(result), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
