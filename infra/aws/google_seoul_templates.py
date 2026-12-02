"""Regional application stack that keeps the existing global HTTPS distribution."""
import json
from pathlib import Path
from google_onboarding_templates import application
from build_ecs_templates import attr, output, ref, sub, resource, template


def regional_application():
    data = application()
    data["Description"] = "DriveMate Seoul regional ECS runtime; reuse the existing global CloudFront distribution."
    del data["Resources"]["Distribution"]
    # Static origin is never deployed in this environment. Avoid an orphaned
    # conditionally-created bucket/OAC whose bindings belong to Distribution.
    for name in ("StaticWebBucket", "StaticWebOac", "StaticWebPolicy"):
        data["Resources"].pop(name, None)
    for name in list(data["Outputs"]):
        if name in ("DistributionId", "WebUrl") or "Static" in name:
            del data["Outputs"][name]
    data["Outputs"]["VpcOriginId"] = output(attr("VpcOrigin", "Id"), "Attach this origin to the retained global distribution only after DB verification")
    data["Outputs"]["LoadBalancerDnsName"] = output(attr("LoadBalancer", "DNSName"), "Private Seoul ALB DNS")
    deployment = data["Resources"]["Service"]["Properties"]["DeploymentConfiguration"]
    deployment.update(MinimumHealthyPercent=100, MaximumPercent=200)
    data["Resources"]["Service"]["Metadata"]["com.aws.cloudformation.Context"]["must"] = [
        "steady state one task", "rolling updates briefly use two tasks", "existing WebSocket sessions reconnect during replacement"]
    data["Parameters"]["TaskSubnetACidr"]["Default"] = "10.62.30.0/24"
    data["Parameters"]["TaskSubnetBCidr"]["Default"] = "10.62.31.0/24"
    return data


def github_deployment():
    data = template("Main-branch GitHub OIDC deployment for the exact DriveMate Seoul runtime.")
    data["Parameters"] = {name: {"Type": "String"} for name in (
        "RepositoryArn", "ServiceArn", "ClusterArn", "ExecutionRoleArn", "TaskRoleArn", "ApiTaskFamily")}
    task_arn = sub("arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task-definition/${ApiTaskFamily}:*")
    def allow(actions, target, **extra):
        return {"Effect": "Allow", "Action": actions, "Resource": target, **extra}
    statements = [
        allow(["ecr:GetAuthorizationToken", "ecs:DescribeTaskDefinition"], "*",
              Condition={"StringEquals": {"aws:RequestedRegion": ref("AWS::Region")}}),
        allow(["ecr:DescribeRepositories", "ecr:DescribeImages", "ecr:DescribeImageScanFindings",
               "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability",
               "ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload", "ecr:PutImage"], ref("RepositoryArn")),
        allow(["ecs:DescribeServices"], ref("ServiceArn")),
        allow(["ecs:UpdateService"], ref("ServiceArn"), Condition={
            "ArnEquals": {"ecs:cluster": ref("ClusterArn")},
            "ArnLike": {"ecs:task-definition": task_arn}}),
        allow(["ecs:RegisterTaskDefinition"], task_arn),
        allow(["ecs:TagResource"], task_arn, Condition={"StringEquals": {"ecs:CreateAction": "RegisterTaskDefinition"}}),
        allow(["iam:PassRole"], [ref("ExecutionRoleArn"), ref("TaskRoleArn")],
              Condition={"StringEquals": {"iam:PassedToService": "ecs-tasks.amazonaws.com"}}),
    ]
    data["Resources"]["GitHubOidc"] = resource("IAM::OIDCProvider", {
        "Url": "https://token.actions.githubusercontent.com", "ClientIdList": ["sts.amazonaws.com"]},
        "GitHub issues short-lived credentials; no stored AWS access keys")
    data["Resources"]["DeployRole"] = resource("IAM::Role", {
        "MaxSessionDuration": 3600,
        "AssumeRolePolicyDocument": {"Version": "2012-10-17", "Statement": [{
            "Effect": "Allow", "Principal": {"Federated": ref("GitHubOidc")},
            "Action": "sts:AssumeRoleWithWebIdentity", "Condition": {"StringEquals": {
                "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
                "token.actions.githubusercontent.com:sub": "repo:cloud-project-mobility@341333303/make_drive_mate@1445282042:ref:refs/heads/main"}}}]},
        "Policies": [{"PolicyName": "DeployOnlyDriveMateSeoul", "PolicyDocument": {"Version": "2012-10-17", "Statement": statements}}]},
        "Publish tested images and update one service with its existing task roles",
        ["main branch only", "no secret reads", "no IAM writes", "no DB, S3 or CloudFront changes"])
    data["Outputs"] = {"DeploymentRoleArn": output(attr("DeployRole", "Arn"), "Set GitHub AWS_ROLE_ARN to this short-lived deployment role")}
    return data


def edge_switch():
    """Phase one: change only the existing distribution origin; preserve rollback resources."""
    data = application()
    data["Parameters"]["RegionalAlbDns"] = {"Type": "String", "AllowedPattern": r"[a-zA-Z0-9.-]+\.elb\.amazonaws\.com"}
    data["Parameters"]["RegionalVpcOriginId"] = {"Type": "String", "AllowedPattern": r"vo_[A-Za-z0-9]+"}
    distribution = data["Resources"]["Distribution"]
    distribution["DeletionPolicy"] = "Retain"
    distribution["UpdateReplacePolicy"] = "Retain"
    origin = distribution["Properties"]["DistributionConfig"]["Origins"][0]
    origin["DomainName"] = ref("RegionalAlbDns")
    origin["VpcOriginConfig"]["VpcOriginId"] = ref("RegionalVpcOriginId")
    return data


def retained_edge():
    """Phase two, only after HTTPS/data checks: remove old regional compute, retain URL."""
    previous = edge_switch()
    data = template("Retained DriveMate global CloudFront URL; regional runtime lives in Seoul.")
    data["Parameters"] = {name: previous["Parameters"][name] for name in ("RegionalAlbDns", "RegionalVpcOriginId")}
    distribution = previous["Resources"]["Distribution"]
    config = distribution["Properties"]["DistributionConfig"]
    config["Origins"] = [config["Origins"][0]]
    config["DefaultCacheBehavior"] = config["DefaultCacheBehavior"]["Fn::If"][2]
    config.pop("CacheBehaviors", None)
    data["Resources"]["Distribution"] = distribution
    data["Outputs"] = {name: previous["Outputs"][name] for name in ("DistributionId", "WebUrl")}
    return data


if __name__ == "__main__":
    for name, build in (("service", regional_application), ("cicd", github_deployment),
                        ("edge-switch", edge_switch), ("edge", retained_edge)):
        path = Path(__file__).with_name("google-seoul-" + name + ".json")
        path.write_text(json.dumps(build(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(path.name)
