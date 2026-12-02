"""Generate isolated Google-onboarding stacks; never updates the existing service."""
import json
from pathlib import Path

from build_ecs_templates import attr, foundation as ecs_foundation, output, ref, resource, service, sub, template
from build_templates import foundation as data_foundation

HERE = Path(__file__).resolve().parent


def foundation():
    data = ecs_foundation()
    data["Description"] = "Isolated DriveMate Google-onboarding network and retained artifacts; no account creation, database, or running compute."
    other = data_foundation()
    data["Resources"].update(other["Resources"])
    data["Outputs"].update(other["Outputs"])
    data["Parameters"] = {"NetworkPrefix": {"Type": "String", "Default": "10.61",
        "AllowedPattern": r"10\.(?:[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])",
        "Description": "First two octets of a dedicated /16 VPC; no peering to the old environment."}}
    r = data["Resources"]
    # Guard validates the JSON boolean form of this IAM Bool condition.
    r["DataPolicy"]["Properties"]["PolicyDocument"]["Statement"][0]["Condition"]["Bool"]["aws:SecureTransport"] = False
    r["Vpc"] = resource("EC2::VPC", {"CidrBlock": sub("${NetworkPrefix}.0.0/16"),
        "EnableDnsSupport": True, "EnableDnsHostnames": True},
        "Keep new account data and application networking independent of the previous environment",
        ["no peering", "never import or replace the previous VPC"])
    r["InternetGateway"] = resource("EC2::InternetGateway", {}, "Outbound HTTPS for explicit public-IP Fargate tasks")
    r["GatewayAttachment"] = resource("EC2::VPCGatewayAttachment", {"VpcId": ref("Vpc"),
        "InternetGatewayId": ref("InternetGateway")}, "Allow external Google, Kakao and model-provider API calls")
    r["PublicRoutes"] = resource("EC2::RouteTable", {"VpcId": ref("Vpc")}, "Task egress without an hourly NAT gateway")
    r["InternetRoute"] = resource("EC2::Route", {"RouteTableId": ref("PublicRoutes"),
        "DestinationCidrBlock": "0.0.0.0/0", "GatewayId": ref("InternetGateway")},
        "Task outbound traffic only; task security group has no public ingress", DependsOn="GatewayAttachment")
    for suffix, octet, zone in (("A", 10, 0), ("B", 20, 1)):
        r["PrivateSubnet" + suffix] = resource("EC2::Subnet", {"VpcId": ref("Vpc"),
            "CidrBlock": sub("${NetworkPrefix}." + str(octet) + ".0/24"),
            "AvailabilityZone": {"Fn::Select": [zone, {"Fn::GetAZs": ""}]}, "MapPublicIpOnLaunch": False},
            "Private ALB and PostgreSQL placement", ["no internet route", "reserve addresses for CloudFront origin ENIs"])
    r["DbSecurity"] = resource("EC2::SecurityGroup", {"GroupDescription": "Only the new application may access PostgreSQL",
        "VpcId": ref("Vpc"), "SecurityGroupEgress": [{"IpProtocol": "tcp", "FromPort": 1, "ToPort": 1,
            "CidrIp": "127.0.0.1/32"}]}, "Start with no ingress; service adds its exact task security-group source",
        ["no public ingress", "do not attach existing databases"])
    r["GoogleSecret"] = resource("SecretsManager::Secret", {
        "Description": "Google OAuth and verified-account Mock allowlist; populate securely before service startup",
        "SecretString": "{}"}, "Keep OAuth credentials, encryption key and account allowlist outside source",
        ["do not print values", "retain encryption key after tokens are stored"],
        DeletionPolicy="Retain", UpdateReplacePolicy="Retain")
    data["Outputs"].update({
        "VpcId": output(ref("Vpc"), "Dedicated new-environment VPC"),
        "PublicRouteTableId": output(ref("PublicRoutes"), "Outbound task route table"),
        "PrivateSubnetIds": output({"Fn::Join": [",", [ref("PrivateSubnetA"), ref("PrivateSubnetB")]]}, "Private ALB and DB subnets"),
        "DbSecurityGroupId": output(ref("DbSecurity"), "Dedicated database security group"),
        "TaskSubnetACidr": output(sub("${NetworkPrefix}.30.0/24"), "Task subnet A created by the service stack"),
        "TaskSubnetBCidr": output(sub("${NetworkPrefix}.31.0/24"), "Task subnet B created by the service stack"),
        "GoogleSecretArn": output(ref("GoogleSecret"), "OAuth runtime secret ARN, never its contents"),
    })
    return data


def database():
    data = template("New DriveMate PostgreSQL database; isolated storage and credentials preserve the prior service.")
    data["Parameters"] = {
        "PrivateSubnetIds": {"Type": "List<AWS::EC2::Subnet::Id>"},
        "DbSecurityGroupId": {"Type": "AWS::EC2::SecurityGroup::Id"},
        "EngineVersion": {"Type": "String", "Default": "18.6", "AllowedPattern": r"18\.[0-9]+"},
    }
    r = data["Resources"]
    r["DbSubnets"] = resource("RDS::DBSubnetGroup", {"DBSubnetGroupDescription": "Isolated private database in two AZs",
        "SubnetIds": ref("PrivateSubnetIds")}, "RDS subnet placement without public network exposure")
    r["DbParameters"] = resource("RDS::DBParameterGroup", {"Family": "postgres18", "Description": "Require PostgreSQL TLS",
        "Parameters": {"rds.force_ssl": "1"}}, "Require TLS; runtime verifies the RDS certificate")
    r["Database"] = resource("RDS::DBInstance", {
        "Engine": "postgres", "EngineVersion": ref("EngineVersion"), "DBInstanceClass": "db.t4g.micro",
        "DBName": "drivemate", "MasterUsername": "drivemate_admin", "ManageMasterUserPassword": True,
        "AllocatedStorage": "20", "MaxAllocatedStorage": 30, "StorageType": "gp3", "StorageEncrypted": True,
        "MultiAZ": False, "PubliclyAccessible": False, "BackupRetentionPeriod": 1, "DeletionProtection": True,
        "AutoMinorVersionUpgrade": True, "DBSubnetGroupName": ref("DbSubnets"),
        "DBParameterGroupName": ref("DbParameters"), "VPCSecurityGroups": [ref("DbSecurityGroupId")],
        "CopyTagsToSnapshot": True, "Tags": [{"Key": "Project", "Value": "DriveMate-Google"}]},
        "Separate accounts and OAuth tokens; small single-AZ deployment follows the existing project budget",
        ["never restore over the old database", "encrypted and private", "one-day backups; no standby failover",
         "master secret restricted to one-off initialization, not API tasks"],
        DeletionPolicy="Retain", UpdateReplacePolicy="Retain")
    data["Outputs"] = {
        "DatabaseHost": output(attr("Database", "Endpoint.Address"), "New private PostgreSQL endpoint"),
        "DatabaseSecretArn": output(attr("Database", "MasterUserSecret.SecretArn"), "One-off initializer only; do not inject into API"),
        "DatabaseId": output(ref("Database"), "New retained database identifier"),
    }
    return data


def application():
    data = service()
    data["Description"] = "Isolated DriveMate Google sign-in and Calendar service; one Fargate task, private ALB and HTTPS CloudFront."
    params = data["Parameters"]
    for name in ("TaskSubnetACidr", "TaskSubnetBCidr"):
        params[name]["AllowedPattern"] = r"10\.(?:[0-9]{1,3})\.(?:[0-9]{1,3})\.0/24"
        params[name]["Default"] = "10.61.30.0/24" if name.endswith("ACidr") else "10.61.31.0/24"
    for name in ("RefreshQueueArn", "RefreshQueueUrl"):
        del params[name]
    params["RagPointerKey"]["Default"] = "releases/disabled/knowledge.json"
    params["RagPointerSha256"]["Default"] = "0" * 64
    params["DesiredCount"] = {"Type": "Number", "Default": 0, "AllowedValues": [0, 1], "Description": "Start only after private DB initialization and image verification."}
    params["GoogleSecretArn"] = {"Type": "String",
        "AllowedPattern": r"arn:aws:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:[A-Za-z0-9/_+=.@-]+",
        "Description": "Existing populated OAuth secret for this environment; no secret value parameters."}
    resources = data["Resources"]
    del resources["CycleTask"]
    del resources["CycleTaskRole"]
    del data["Outputs"]["CycleTaskDefinitionArn"]
    del data["Outputs"]["CycleTaskRoleArn"]
    policy = resources["ExecutionRole"]["Properties"]["Policies"][0]["PolicyDocument"]["Statement"]
    next(s for s in policy if "secretsmanager:GetSecretValue" in s["Action"])["Resource"].append(ref("GoogleSecretArn"))
    api = resources["ApiTask"]["Properties"]["ContainerDefinitions"][0]
    api["Environment"] = [item for item in api["Environment"] if item.get("Name") != "DRIVEMATE_ALLOW_LLM"]
    next(e for e in api["Environment"] if e["Name"] == "DRIVEMATE_PROVIDER_MODE")["Value"] = "live"
    api["Environment"].append({"Name": "DRIVEMATE_KNOWLEDGE_ENABLED", "Value": "false"})
    api["Environment"].append({"Name": "DRIVEMATE_ANALYTICS_ENABLED", "Value": "false"})
    resources["Service"]["Properties"]["DesiredCount"] = ref("DesiredCount")
    for name in ("DRIVEMATE_GOOGLE_CLIENT_ID", "DRIVEMATE_GOOGLE_CLIENT_SECRET", "DRIVEMATE_GOOGLE_REDIRECT_URI",
                 "DRIVEMATE_TOKEN_ENCRYPTION_KEY", "DRIVEMATE_HYUNDAI_MOCK_GOOGLE_EMAILS"):
        api["Secrets"].append({"Name": name, "ValueFrom": sub("${GoogleSecretArn}:" + name + "::")})
    resources["Service"]["Properties"]["Tags"] = [{"Key": "Project", "Value": "DriveMate-Google"}]
    data["Metadata"]["com.aws.cloudformation.Context"] = {
        "must": ["deploy into a new stack only", "all database and secret parameters must belong to the new environment",
                 "never point this service at the prior account database", "no automatic collection jobs are started"],
        "ref": ["infra/aws/GOOGLE-ONBOARDING.md"],
    }
    return data


if __name__ == "__main__":
    for name, build in (("foundation", foundation), ("database", database), ("service", application)):
        destination = HERE / ("google-onboarding-" + name + ".json")
        destination.write_text(json.dumps(build(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(destination.name, destination.stat().st_size)
