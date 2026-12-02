"""Regional relocation must preserve the browser origin and deployment scope."""
import json
import unittest
import google_seoul_templates as templates
from test_google_onboarding_templates import walk


class SeoulEnvironmentTests(unittest.TestCase):
    def test_regional_stack_never_creates_another_distribution(self):
        data = templates.regional_application()
        self.assertNotIn("AWS::CloudFront::Distribution", {r["Type"] for r in data["Resources"].values()})
        self.assertIn("VpcOriginId", data["Outputs"])
        self.assertEqual(data["Parameters"]["DesiredCount"]["Default"], 0)
        deployment = data["Resources"]["Service"]["Properties"]["DeploymentConfiguration"]
        self.assertEqual((deployment["MinimumHealthyPercent"], deployment["MaximumPercent"]), (100, 200))

    def test_references_resolve(self):
        for build in (templates.regional_application, templates.github_deployment, templates.edge_switch, templates.retained_edge):
            data = build()
            names = set(data["Resources"]) | set(data.get("Parameters", {}))
            for node in walk(data):
                if "Ref" in node:
                    self.assertTrue(node["Ref"] in names or node["Ref"].startswith("AWS::"), node)
                if "Fn::GetAtt" in node:
                    self.assertIn(node["Fn::GetAtt"][0], data["Resources"])

    def test_edge_transition_keeps_distribution_identity_and_cookie_forwarding(self):
        switch = templates.edge_switch()
        edge = templates.retained_edge()
        self.assertIn("Service", switch["Resources"])
        self.assertEqual(set(edge["Resources"]), {"Distribution"})
        resource = edge["Resources"]["Distribution"]
        self.assertEqual(resource["DeletionPolicy"], "Retain")
        config = resource["Properties"]["DistributionConfig"]
        self.assertEqual(config["Origins"][0]["Id"], "App")
        self.assertEqual(config["DefaultCacheBehavior"]["CachePolicyId"], "4135ea2d-6df8-44a3-9df3-4b5a84be39ad")
        self.assertEqual(config["DefaultCacheBehavior"]["OriginRequestPolicyId"], "216adef6-5c7f-47e4-b989-5492eafa07d3")

    def test_oidc_only_trusts_main_and_sts_audience(self):
        role = templates.github_deployment()["Resources"]["DeployRole"]["Properties"]
        condition = role["AssumeRolePolicyDocument"]["Statement"][0]["Condition"]["StringEquals"]
        self.assertEqual(condition["token.actions.githubusercontent.com:aud"], "sts.amazonaws.com")
        self.assertEqual(condition["token.actions.githubusercontent.com:sub"],
                         "repo:cloud-project-mobility@341333303/make_drive_mate@1445282042:ref:refs/heads/main")

    def test_deployment_cannot_read_secrets_or_change_infrastructure(self):
        role = templates.github_deployment()["Resources"]["DeployRole"]["Properties"]
        statements = role["Policies"][0]["PolicyDocument"]["Statement"]
        actions = {a for s in statements for a in s["Action"]}
        self.assertFalse(any(a.startswith(("s3:", "secretsmanager:", "cloudfront:", "rds:")) for a in actions))
        self.assertEqual({a for a in actions if a.startswith("iam:")}, {"iam:PassRole"})
        passthrough = next(s for s in statements if "iam:PassRole" in s["Action"])
        self.assertEqual(passthrough["Resource"], [{"Ref": "ExecutionRoleArn"}, {"Ref": "TaskRoleArn"}])
        register = next(s for s in statements if "ecs:RegisterTaskDefinition" in s["Action"])
        self.assertNotEqual(register["Resource"], "*")
        self.assertIn("${ApiTaskFamily}", json.dumps(register["Resource"]))


if __name__ == "__main__":
    unittest.main()
