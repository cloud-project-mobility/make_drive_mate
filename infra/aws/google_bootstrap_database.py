"""Run once in a dedicated ECS task role; never invoked by the API entrypoint."""
import hashlib
import json
import os
import sys
import zipfile

import boto3
import psycopg
from psycopg import sql


def main():
    region = os.environ["AWS_REGION"]
    client = boto3.Session(region_name=region).client("secretsmanager")
    master = json.loads(client.get_secret_value(SecretId=os.environ["BOOTSTRAP_DB_SECRET_ARN"])["SecretString"])
    app = json.loads(client.get_secret_value(SecretId=os.environ["BOOTSTRAP_APP_SECRET_ARN"])["SecretString"])
    with zipfile.ZipFile("/opt/drivemate/backend-spring/target/drivemate-api-0.2.0.jar") as jar:
        schema = jar.read("BOOT-INF/classes/schema.sql")
    connection = psycopg.connect(host=os.environ["DRIVEMATE_DB_HOST"], dbname="drivemate",
        user=master["username"], password=master["password"], sslmode="verify-full",
        sslrootcert="/etc/drivemate/rds-global-bundle.pem", connect_timeout=15)
    try:
        with connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1 FROM pg_roles WHERE rolname=%s", ("drivemate_app",))
                action = "ALTER ROLE" if cursor.fetchone() else "CREATE ROLE"
                cursor.execute(sql.SQL(action + " {} LOGIN PASSWORD {}").format(sql.Identifier("drivemate_app"),
                    sql.Literal(app["DRIVEMATE_DB_PASSWORD"])))
                cursor.execute("SELECT pg_has_role(current_user, %s, 'SET')", ("drivemate_app",))
                if not cursor.fetchone()[0]:
                    cursor.execute(sql.SQL("GRANT {} TO {} WITH SET TRUE").format(
                        sql.Identifier("drivemate_app"), sql.Identifier(master["username"])))
                cursor.execute("GRANT CONNECT ON DATABASE drivemate TO drivemate_app")
                cursor.execute("GRANT USAGE, CREATE ON SCHEMA public TO drivemate_app")
                cursor.execute("SET ROLE drivemate_app")
                cursor.execute(schema.decode("utf-8"))
                cursor.execute("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' "
                    "AND ((table_name='sessions' AND column_name='auth_provider') OR "
                    "(table_name='google_login_attempts' AND column_name IN ('platform','browser_binding_hash','return_code_hash')))")
                if cursor.fetchone()[0] != 4:
                    raise RuntimeError("Google login schema verification failed")
        print(json.dumps({"initialized": True, "schema_sha256": hashlib.sha256(schema).hexdigest(), "google_columns_verified": 4}))
    finally:
        connection.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Never let driver tracebacks or SQL text expose a credential in task logs.
        print(json.dumps({"initialized": False, "error_type": type(error).__name__}), file=sys.stderr)
        sys.exit(1)
