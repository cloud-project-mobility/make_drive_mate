"""Isolation and secret-boundary checks for the independently deployed environment."""
import json
import unittest

import google_onboarding_templates as templates


def walk(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from walk(child)
    elif isinstance(value, list):
        for child in value:
            yield from walk(child)


class GoogleEnvironmentTests(unittest.TestCase):
    def test_no_old_resources_are_imported_or_named(self):
        for build in (templates.foundation, templates.database, templates.application):
            document = build()
            text = json.dumps(document)
            self.assertNotIn("Fn::ImportValue", text)
            self.assertNotIn("20261104", text)
            self.assertNotIn("@gmail.com", text)
            self.assertNotIn("@khu.ac.kr", text)
            self.assertFalse(any(r["Type"].startswith("AWS::Organizations::") for r in document["Resources"].values()))

    def test_all_references_resolve_after_removing_unneeded_cycle(self):
        for build in (templates.foundation, templates.database, templates.application):
            document = build()
            names = set(document["Resources"]) | set(document.get("Parameters", {}))
            for node in walk(document):
                if "Ref" in node:
                    self.assertTrue(node["Ref"] in names or node["Ref"].startswith("AWS::"), node)
                if "Fn::GetAtt" in node:
                    self.assertIn(node["Fn::GetAtt"][0], document["Resources"])

    def test_data_and_credentials_survive_compute_replacement(self):
        for build in (templates.foundation, templates.database):
            for r in build()["Resources"].values():
                if r["Type"] in {"AWS::RDS::DBInstance", "AWS::S3::Bucket", "AWS::SecretsManager::Secret", "AWS::ECR::Repository"}:
                    self.assertEqual(r["DeletionPolicy"], "Retain")
                    self.assertEqual(r["UpdateReplacePolicy"], "Retain")
        db = templates.database()["Resources"]["Database"]["Properties"]
        self.assertTrue(db["StorageEncrypted"])
        self.assertTrue(db["ManageMasterUserPassword"])
        self.assertFalse(db["PubliclyAccessible"])
        self.assertTrue(db["DeletionProtection"])

    def test_oauth_secrets_only_injected_into_api(self):
        resources = templates.application()["Resources"]
        containers = resources["ApiTask"]["Properties"]["ContainerDefinitions"]
        self.assertEqual({c["Name"] for c in containers}, {"api", "nginx"})
        for container in containers:
            text = json.dumps(container)
            self.assertNotIn("MasterUserSecret", text)
            self.assertNotIn("DRIVEMATE_DB_MASTER_PASSWORD", text)
            if container["Name"] == "nginx":
                self.assertEqual(container["Secrets"], [])
            else:
                secrets = {s["Name"] for s in container["Secrets"] if "Name" in s}
                self.assertIn("DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS", secrets)
                self.assertIn("DRIVEMATE_GOOGLE_CLIENT_SECRET", secrets)
                env = {e["Name"]: e["Value"] for e in container["Environment"] if "Name" in e}
                self.assertEqual(env["DRIVEMATE_PROVIDER_MODE"], "live")
                self.assertEqual(env["SPRING_SQL_INIT_MODE"], "never")

    def test_no_public_ingress_and_no_nat_or_collection_jobs(self):
        for build in (templates.foundation, templates.database, templates.application):
            for resource in build()["Resources"].values():
                self.assertNotIn(resource["Type"], {"AWS::EC2::NatGateway", "AWS::Scheduler::Schedule", "AWS::Events::Rule"})
                props = resource.get("Properties", {})
                rules = props.get("SecurityGroupIngress", [])
                if resource["Type"] == "AWS::EC2::SecurityGroupIngress":
                    rules = [props]
                for rule in rules:
                    self.assertNotEqual(rule.get("CidrIp"), "0.0.0.0/0")
                    self.assertNotEqual(rule.get("CidrIpv6"), "::/0")


if __name__ == "__main__":
    unittest.main()
