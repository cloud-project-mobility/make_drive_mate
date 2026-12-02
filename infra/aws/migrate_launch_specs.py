"""Explicit additive migration for the packaged vehicle launch-specification catalog.

Run once in an isolated task before releasing the catalog reader. Uses only the
existing application database role; never reads or rewrites account records.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sys

DDL = """CREATE TABLE IF NOT EXISTS public.vehicle_launch_specs (
  catalog_id VARCHAR(80) PRIMARY KEY REFERENCES public.vehicle_catalog(id),
  content_hash VARCHAR(64) NOT NULL,
  spec_body TEXT NOT NULL
)"""
EXPECTED_COLUMNS = [
    ("catalog_id", "character varying", 80, "NO"),
    ("content_hash", "character varying", 64, "NO"),
    ("spec_body", "text", None, "NO"),
]
EXPECTED_CONSTRAINTS = {
    "PRIMARY KEY (catalog_id)",
    "FOREIGN KEY (catalog_id) REFERENCES vehicle_catalog(id)",
}


class MigrationError(ValueError):
    """Static validation codes only; never carry driver or connection details."""


def connection_options(environment):
    region = environment.get("AWS_REGION", "")
    host = environment.get("DRIVEMATE_DB_HOST", "")
    password = environment.get("DRIVEMATE_DB_PASSWORD", "")
    if (not re.fullmatch(r"[a-z]{2}(?:-[a-z]+)+-[0-9]", region)
            or not re.fullmatch(r"[a-z0-9-]+\.[a-z0-9]+\." + re.escape(region)
                                + r"\.rds\.amazonaws\.com", host)
            or not password):
        raise MigrationError("invalid_rds_connection_environment")
    return dict(host=host, dbname="drivemate", user="drivemate_app", password=password,
                sslmode="verify-full", sslrootcert="/etc/drivemate/rds-global-bundle.pem",
                connect_timeout=15, autocommit=True)


def migrate(connection):
    with connection.transaction():
        connection.execute("SET LOCAL search_path = public, pg_catalog")
        connection.execute("SET LOCAL lock_timeout = '5s'")
        connection.execute("SET LOCAL statement_timeout = '30s'")
        if connection.execute("SELECT current_database(), current_user").fetchone() != ("drivemate", "drivemate_app"):
            raise MigrationError("unexpected_database_or_role")
        connection.execute("SELECT pg_advisory_xact_lock(20261203, 817001)")
        if not connection.execute("SELECT to_regclass('public.vehicle_catalog')").fetchone()[0]:
            raise MigrationError("existing_catalog_missing")
        existed = bool(connection.execute("SELECT to_regclass('public.vehicle_launch_specs')").fetchone()[0])
        connection.execute(DDL)
        columns = connection.execute(
            "SELECT column_name, data_type, character_maximum_length, is_nullable "
            "FROM information_schema.columns WHERE table_schema='public' "
            "AND table_name='vehicle_launch_specs' ORDER BY ordinal_position").fetchall()
        constraints = connection.execute(
            "SELECT contype, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conrelid='public.vehicle_launch_specs'::regclass").fetchall()
        if columns != EXPECTED_COLUMNS:
            raise MigrationError("unexpected_launch_spec_columns")
        # PostgreSQL 18 also catalogs NOT NULL constraints here. Nullability is
        # checked above through information_schema on every supported version.
        if {definition for kind, definition in constraints if kind != "n"} != EXPECTED_CONSTRAINTS:
            raise MigrationError("unexpected_launch_spec_constraints")
    return {"migration": "20261203_vehicle_launch_specs", "verified": True,
            "created": not existed, "schema_sha256": hashlib.sha256(DDL.encode()).hexdigest(),
            "account_records_modified": False}


def main():
    try:
        import psycopg
        with psycopg.connect(**connection_options(os.environ)) as connection:
            result = migrate(connection)
            repeated = migrate(connection)
            if repeated["created"] or repeated["schema_sha256"] != result["schema_sha256"]:
                raise MigrationError("repeated_schema_mismatch")
            result["repeat_verified"] = True
        print(json.dumps(result))
        return 0
    except Exception as error:
        # Driver errors and SQL diagnostics may include private connection details.
        result = {"migration": "20261203_vehicle_launch_specs", "verified": False,
                  "error_type": type(error).__name__}
        if isinstance(error, MigrationError):
            result["validation_code"] = str(error)
        print(json.dumps(result), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
