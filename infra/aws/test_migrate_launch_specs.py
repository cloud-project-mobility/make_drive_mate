import contextlib
import unittest

import migrate_launch_specs as migration


class Connection:
    def __init__(self, *, exists=False, role="drivemate_app", columns=None, constraints=None):
        self.exists, self.role = exists, role
        self.columns = migration.EXPECTED_COLUMNS if columns is None else columns
        self.constraints = migration.EXPECTED_CONSTRAINTS if constraints is None else constraints
        self.queries, self.committed, self.rolled_back = [], False, False

    @contextlib.contextmanager
    def transaction(self):
        try:
            yield
            self.committed = True
        except Exception:
            self.rolled_back = True
            raise

    def execute(self, query):
        self.queries.append(query)
        self.query = query
        return self

    def fetchone(self):
        if self.query == "SELECT current_database(), current_user":
            return "drivemate", self.role
        return ("vehicle_launch_specs" if self.exists else None,) if "vehicle_launch_specs" in self.query else ("vehicle_catalog",)

    def fetchall(self):
        if "information_schema.columns" in self.query:
            return self.columns
        return [("p" if row.startswith("PRIMARY") else "f", row) for row in self.constraints] + [
            ("n", "NOT NULL catalog_id"), ("n", "NOT NULL content_hash"), ("n", "NOT NULL spec_body")]


class LaunchSpecMigrationTests(unittest.TestCase):
    def test_repeated_migration_verifies_without_dml(self):
        for exists in [False, True]:
            connection = Connection(exists=exists)
            result = migration.migrate(connection)
            self.assertEqual(result["created"], not exists)
            self.assertTrue(connection.committed)
            self.assertFalse(result["account_records_modified"])
            self.assertEqual([q for q in connection.queries if q.startswith("CREATE")], [migration.DDL])
            self.assertFalse(any(q.startswith(("INSERT", "UPDATE", "DELETE", "DROP", "ALTER")) for q in connection.queries))

    def test_existing_incompatible_schema_rolls_back(self):
        for changes in ({"columns": migration.EXPECTED_COLUMNS[:-1]}, {"constraints": {"PRIMARY KEY (catalog_id)"}}):
            connection = Connection(exists=True, **changes)
            with self.assertRaises(ValueError):
                migration.migrate(connection)
            self.assertTrue(connection.rolled_back)
            self.assertFalse(connection.committed)

    def test_master_role_is_rejected_before_ddl(self):
        connection = Connection(role="postgres")
        with self.assertRaises(ValueError):
            migration.migrate(connection)
        self.assertNotIn(migration.DDL, connection.queries)

    def test_postgres_18_not_null_metadata_does_not_replace_column_validation(self):
        columns = [*migration.EXPECTED_COLUMNS[:-1], ("spec_body", "text", None, "YES")]
        with self.assertRaisesRegex(migration.MigrationError, "unexpected_launch_spec_columns"):
            migration.migrate(Connection(columns=columns))

    def test_connection_requires_rds_region_and_tls(self):
        environment = {"AWS_REGION": "ap-northeast-2", "DRIVEMATE_DB_HOST": "drivemate.example.ap-northeast-2.rds.amazonaws.com",
                       "DRIVEMATE_DB_PASSWORD": "test-password"}
        options = migration.connection_options(environment)
        self.assertEqual((options["user"], options["dbname"], options["sslmode"]), ("drivemate_app", "drivemate", "verify-full"))
        for host in ["localhost", "other.example.ap-southeast-2.rds.amazonaws.com", "drivemate.example.ap-northeast-2.rds.amazonaws.com.attacker.invalid"]:
            with self.assertRaises(ValueError):
                migration.connection_options({**environment, "DRIVEMATE_DB_HOST": host})


if __name__ == "__main__":
    unittest.main()
