"""One-off, bounded PostgreSQL transfer. Never invoked by the application.

Run only in an isolated ECS task with exact source/target secret and S3 key IAM.
Export uses one repeatable-read snapshot for pg_dump and row digests. Restore
refuses any nonempty target. The operator freezes source writes for the final
export and keeps the original DB until cutover verification is complete.
"""
from __future__ import annotations
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

MAX_BYTES = 128 * 1024 * 1024
CA = "/etc/drivemate/rds-global-bundle.pem"
PG_BIN = "/usr/lib/postgresql/18/bin/"


def required(name):
    value = os.environ.get(name, "")
    if not value:
        raise ValueError("missing_configuration")
    return value


def digest_rows(rows):
    digest = hashlib.sha256()
    count = 0
    for row in rows:
        value = row[0].encode("utf-8")
        digest.update(len(value).to_bytes(8, "big"))
        digest.update(value)
        count += 1
    return {"rows": count, "sha256": digest.hexdigest()}


def table_manifest(conn):
    from psycopg import sql
    tables = conn.execute("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename").fetchall()
    result = {}
    for (table,) in tables:
        query = sql.SQL("SELECT row_to_json(t)::text FROM public.{} AS t ORDER BY row_to_json(t)::text COLLATE \"C\"").format(sql.Identifier(table))
        result[table] = digest_rows(conn.execute(query))
    return result


def connect(secret, host, database, *, app=False):
    import psycopg
    return psycopg.connect(host=host, port=5432, dbname=database,
        user="drivemate_app" if app else secret["username"],
        password=secret["DRIVEMATE_DB_PASSWORD"] if app else secret["password"],
        sslmode="verify-full", sslrootcert=CA, connect_timeout=15)


def client_env(secret, host, database):
    return {**os.environ, "PGHOST": host, "PGPORT": "5432", "PGDATABASE": database,
            "PGUSER": "drivemate_app", "PGPASSWORD": secret["DRIVEMATE_DB_PASSWORD"],
            "PGSSLMODE": "verify-full", "PGSSLROOTCERT": CA, "PGCONNECT_TIMEOUT": "15"}


def run_client(name, arguments, env):
    # PostgreSQL diagnostics can contain SQL/data; surface only exit status.
    result = subprocess.run([PG_BIN + name, *arguments], env=env,
                            capture_output=True, timeout=600)
    if result.returncode:
        raise RuntimeError("postgres_client_failed_" + str(result.returncode))


def export_database(s3, app, host, bucket, prefix):
    with tempfile.TemporaryDirectory(prefix="drivemate-migration-") as directory:
        archive = Path(directory) / "database.dump"
        with connect(app, host, "drivemate", app=True) as conn:
            conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            size = conn.execute("SELECT pg_database_size(current_database())").fetchone()[0]
            if size > MAX_BYTES:
                raise ValueError("database_exceeds_reviewed_bound")
            snapshot = conn.execute("SELECT pg_export_snapshot()").fetchone()[0]
            run_client("pg_dump", ["--format=custom", "--no-owner", "--no-privileges",
                "--snapshot=" + snapshot, "--file=" + str(archive)], client_env(app, host, "drivemate"))
            tables = table_manifest(conn)
        content = archive.read_bytes()
        if len(content) > MAX_BYTES:
            raise ValueError("archive_exceeds_reviewed_bound")
        manifest = {"format": 1, "postgres_major": 18, "tables": tables,
                    "archive_bytes": len(content), "archive_sha256": hashlib.sha256(content).hexdigest()}
        for suffix, body in (("database.dump", content), ("manifest.json", json.dumps(manifest, sort_keys=True).encode())):
            s3.put_object(Bucket=bucket, Key=prefix + "/" + suffix, Body=body, ServerSideEncryption="AES256")
        print(json.dumps({"phase": "export", "verified": True, "table_count": len(tables),
                          "row_count": sum(v["rows"] for v in tables.values()), "archive_bytes": len(content)}))


def restore_database(s3, app, master, host, database, bucket, prefix):
    from psycopg import sql
    if database not in {"drivemate", "drivemate_rehearsal"} or ".ap-northeast-2.rds.amazonaws.com" not in host:
        raise ValueError("unapproved_target")
    with connect(master, host, "postgres") as conn:
        conn.autocommit = True
        if conn.execute("SELECT 1 FROM pg_roles WHERE rolname='drivemate_app'").fetchone() is None:
            conn.execute(sql.SQL("CREATE ROLE drivemate_app LOGIN PASSWORD {}").format(sql.Literal(app["DRIVEMATE_DB_PASSWORD"])))
        conn.execute(sql.SQL("GRANT drivemate_app TO {}").format(sql.Identifier(master["username"])))
        if conn.execute("SELECT 1 FROM pg_database WHERE datname=%s", (database,)).fetchone() is None:
            conn.execute(sql.SQL("CREATE DATABASE {} OWNER drivemate_app").format(sql.Identifier(database)))
    with connect(master, host, database) as conn:
        if conn.execute("SELECT 1 FROM pg_tables WHERE schemaname='public' LIMIT 1").fetchone():
            raise ValueError("target_not_empty")
        conn.execute("GRANT USAGE, CREATE ON SCHEMA public TO drivemate_app")
        conn.execute(sql.SQL("GRANT CONNECT, TEMPORARY ON DATABASE {} TO drivemate_app").format(sql.Identifier(database)))
    manifest = json.loads(s3.get_object(Bucket=bucket, Key=prefix + "/manifest.json")["Body"].read(MAX_BYTES + 1))
    if manifest.get("format") != 1 or manifest.get("postgres_major") != 18:
        raise ValueError("unsupported_manifest")
    response = s3.get_object(Bucket=bucket, Key=prefix + "/database.dump")
    if response["ContentLength"] > MAX_BYTES:
        raise ValueError("archive_exceeds_reviewed_bound")
    content = response["Body"].read(MAX_BYTES + 1)
    if len(content) != manifest["archive_bytes"] or hashlib.sha256(content).hexdigest() != manifest["archive_sha256"]:
        raise ValueError("archive_integrity_failed")
    with tempfile.TemporaryDirectory(prefix="drivemate-migration-") as directory:
        archive = Path(directory) / "database.dump"
        archive.write_bytes(content)
        run_client("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", "--single-transaction",
                                 "--dbname=" + database, str(archive)], client_env(app, host, database))
    with connect(app, host, database, app=True) as conn:
        actual = table_manifest(conn)
    if actual != manifest["tables"]:
        raise ValueError("restored_rows_differ")
    evidence = {"phase": "restore", "verified": True, "all_row_digests_match": True,
                "table_count": len(actual), "row_count": sum(v["rows"] for v in actual.values()),
                "archive_sha256": manifest["archive_sha256"], "rehearsal": database.endswith("_rehearsal")}
    s3.put_object(Bucket=bucket, Key=prefix + "/verified.json", Body=json.dumps(evidence).encode(), ServerSideEncryption="AES256")
    print(json.dumps(evidence))


def main():
    import boto3
    region, mode = required("AWS_REGION"), required("MIGRATION_MODE")
    host = required("MIGRATION_DB_HOST")
    if not re.fullmatch(r"[a-zA-Z0-9.-]+\.rds\.amazonaws\.com", host):
        raise ValueError("invalid_host")
    secret = boto3.client("secretsmanager", region_name=region)
    app = json.loads(secret.get_secret_value(SecretId=required("MIGRATION_APP_SECRET_ARN"))["SecretString"])
    s3 = boto3.client("s3", region_name="ap-northeast-2")
    bucket, prefix = required("MIGRATION_BUCKET"), required("MIGRATION_PREFIX")
    if not prefix.startswith("migration/20261202/"):
        raise ValueError("invalid_prefix")
    if mode == "export":
        export_database(s3, app, host, bucket, prefix)
    elif mode == "restore":
        master = json.loads(secret.get_secret_value(SecretId=required("MIGRATION_MASTER_SECRET_ARN"))["SecretString"])
        restore_database(s3, app, master, host, required("MIGRATION_DATABASE"), bucket, prefix)
    else:
        raise ValueError("invalid_mode")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(json.dumps({"verified": False, "error_type": type(exc).__name__}), file=sys.stderr)
        sys.exit(1)
