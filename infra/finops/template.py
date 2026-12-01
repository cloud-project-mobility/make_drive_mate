"""Render the optional public verification pool stack. No AWS calls."""

import json
from planner import POLICY


def ref(name):
    return {"Ref": name}


def sub(value):
    return {"Fn::Sub": value}


def arn(name):
    return {"Fn::GetAtt": [name, "Arn"]}


def allow(actions, resource, **extra):
    return {"Effect": "Allow", "Action": actions, "Resource": resource, **extra}


def role(service, statements):
    trust = {"Effect": "Allow", "Principal": {"Service": service}, "Action": "sts:AssumeRole"}
    return {
        "Type": "AWS::IAM::Role",
        "Properties": {
            "AssumeRolePolicyDocument": {"Version": "2012-10-17", "Statement": [trust]},
            "Policies": [
                {"PolicyName": "work", "PolicyDocument": {"Version": "2012-10-17", "Statement": statements}}
            ],
        },
    }


def definition():
    p = {
        name: {"Type": "String"}
        for name in (
            "ClusterArn",
            "TaskExecutionRoleArn",
            "WorkerImageDigest",
            "PrivateBucket",
            "WorkerLogGroupName",
            "CodeBucket",
            "CodeKey",
            "CodeVersion",
            "Owner",
            "CostCenter",
            "Environment",
        )
    }
    p["WorkerImageDigest"]["AllowedPattern"] = (
        r".+[.]dkr[.]ecr[.]ap-northeast-2[.]amazonaws[.]com/.+@sha256:[0-9a-f]{64}"
    )
    p.update(
        Subnets={"Type": "List<AWS::EC2::Subnet::Id>"},
        SecurityGroup={"Type": "AWS::EC2::SecurityGroup::Id"},
        Schedule={"Type": "String", "Default": "DISABLED", "AllowedValues": ["ENABLED", "DISABLED"]},
        Capacity={"Type": "String", "Default": "FARGATE", "AllowedValues": ["FARGATE", "FARGATE_SPOT"]},
        Mode={"Type": "String", "Default": "shadow", "AllowedValues": ["shadow", "canary"]},
    )
    for name in ("HourBudgetMicroUsd", "DayBudgetMicroUsd", "MonthBudgetMicroUsd", "DemoUntil"):
        p[name] = {"Type": "Number", "Default": 0, "MinValue": 0}
    tags = [
        {"Key": "Project", "Value": "DriveMate"},
        {"Key": "Workload", "Value": "public-aggregate-verify"},
    ]
    tags += [{"Key": k, "Value": ref(k)} for k in ("Owner", "CostCenter", "Environment")]
    r = {}
    r["DLQ"] = {
        "Type": "AWS::SQS::Queue",
        "Properties": {"MessageRetentionPeriod": 1209600, "SqsManagedSseEnabled": True, "Tags": tags},
    }
    r["WorkQueue"] = {
        "Type": "AWS::SQS::Queue",
        "Properties": {
            "VisibilityTimeout": 90,
            "SqsManagedSseEnabled": True,
            "RedrivePolicy": {"maxReceiveCount": 3, "deadLetterTargetArn": arn("DLQ")},
            "Tags": tags,
        },
    }
    r["State"] = {
        "Type": "AWS::DynamoDB::Table",
        "DeletionPolicy": "Retain",
        "UpdateReplacePolicy": "Retain",
        "Properties": {
            "BillingMode": "PAY_PER_REQUEST",
            "AttributeDefinitions": [{"AttributeName": "id", "AttributeType": "S"}],
            "KeySchema": [{"AttributeName": "id", "KeyType": "HASH"}],
            "Tags": tags,
        },
    }
    r["Log"] = {"Type": "AWS::Logs::LogGroup", "Properties": {"RetentionInDays": 14, "Tags": tags}}
    r["WorkerRole"] = role(
        "ecs-tasks.amazonaws.com",
        [
            allow(["sqs:ReceiveMessage", "sqs:DeleteMessage"], arn("WorkQueue")),
            allow(
                "s3:GetObject",
                sub("arn:${AWS::Partition}:s3:::${PrivateBucket}/data/cycles/*/summary.json"),
            ),
            allow(
                "s3:PutObject", sub("arn:${AWS::Partition}:s3:::${PrivateBucket}/data/finops/verified/v1/*")
            ),
        ],
    )
    r["Worker"] = {
        "Type": "AWS::ECS::TaskDefinition",
        "Properties": {
            "Cpu": str(int(POLICY["worker_vcpu"] * 1024)),
            "Memory": str(int(POLICY["worker_gib"] * 1024)),
            "NetworkMode": "awsvpc",
            "RequiresCompatibilities": ["FARGATE"],
            "RuntimePlatform": {"CpuArchitecture": "X86_64", "OperatingSystemFamily": "LINUX"},
            "TaskRoleArn": arn("WorkerRole"),
            "ExecutionRoleArn": ref("TaskExecutionRoleArn"),
            "Tags": tags,
            "ContainerDefinitions": [
                {
                    "Name": "verify",
                    "Essential": True,
                    "Image": ref("WorkerImageDigest"),
                    "ReadonlyRootFilesystem": True,
                    "StopTimeout": 30,
                    "EntryPoint": ["/opt/drivemate/venv/bin/python"],
                    "Command": ["/opt/drivemate/backend/scripts/public_report_worker.py"],
                    "Environment": [
                        {"Name": key, "Value": val}
                        for key, val in {
                            "VERIFY_QUEUE_URL": ref("WorkQueue"),
                            "REPORT_BUCKET": ref("PrivateBucket"),
                            "IDLE_POLL_SECONDS": str(POLICY["idle_poll_seconds"]),
                            "WORKER_LIFETIME_SECONDS": str(POLICY["worker_lifetime_seconds"]),
                        }.items()
                    ],
                    "LogConfiguration": {
                        "LogDriver": "awslogs",
                        "Options": {
                            "awslogs-group": ref("WorkerLogGroupName"),
                            "awslogs-region": ref("AWS::Region"),
                            "awslogs-stream-prefix": "verify",
                        },
                    },
                }
            ],
        },
    }
    r["ControllerRole"] = role(
        "lambda.amazonaws.com",
        [
            allow(
                "ecs:RunTask", ref("Worker"), Condition={"ArnEquals": {"ecs:cluster": ref("ClusterArn")}}
            ),
            allow(
                "ecs:DescribeTasks",
                sub("arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task/*"),
                Condition={"ArnEquals": {"ecs:cluster": ref("ClusterArn")}},
            ),
            allow(
                "ecs:TagResource",
                sub("arn:${AWS::Partition}:ecs:${AWS::Region}:${AWS::AccountId}:task/*"),
                Condition={"StringEquals": {"ecs:CreateAction": "RunTask"}},
            ),
            allow(
                "iam:PassRole",
                [arn("WorkerRole"), ref("TaskExecutionRoleArn")],
                Condition={"StringEquals": {"iam:PassedToService": "ecs-tasks.amazonaws.com"}},
            ),
            allow("sqs:GetQueueAttributes", arn("WorkQueue")),
            allow("cloudwatch:GetMetricStatistics", "*"),
            allow(["dynamodb:GetItem", "dynamodb:PutItem"], arn("State")),
            allow(["logs:CreateLogStream", "logs:PutLogEvents"], arn("Log")),
        ],
    )
    env = {
        "CLUSTER": ref("ClusterArn"),
        "QUEUE": ref("WorkQueue"),
        "STATE_TABLE": ref("State"),
        "SECURITY_GROUP": ref("SecurityGroup"),
        "SUBNETS": {"Fn::Join": [",", ref("Subnets")]},
        "TASK_DEF": ref("Worker"),
        "MODE": ref("Mode"),
        "CAPACITY": ref("Capacity"),
        "DEMO_UNTIL": ref("DemoUntil"),
    }
    for period in ("Hour", "Day", "Month"):
        env[period.upper() + "_BUDGET_MICRO_USD"] = ref(period + "BudgetMicroUsd")
    r["Controller"] = {
        "Type": "AWS::Lambda::Function",
        "Properties": {
            "Runtime": "python3.12",
            "Role": arn("ControllerRole"),
            "Code": {
                "S3Bucket": ref("CodeBucket"),
                "S3Key": ref("CodeKey"),
                "S3ObjectVersion": ref("CodeVersion"),
            },
            "Handler": "controller.handler",
            "Timeout": 45,
            "MemorySize": 128,
            "ReservedConcurrentExecutions": 1,
            "Environment": {"Variables": env},
            "LoggingConfig": {"LogGroup": ref("Log")},
            "Tags": tags,
        },
    }
    r["Trigger"] = {
        "Type": "AWS::Events::Rule",
        "Properties": {
            "ScheduleExpression": "rate(5 minutes)",
            "State": ref("Schedule"),
            "Targets": [
                {
                    "Id": "controller",
                    "Arn": arn("Controller"),
                    "RetryPolicy": {"MaximumRetryAttempts": 1, "MaximumEventAgeInSeconds": 300},
                }
            ],
        },
    }
    r["Invoke"] = {
        "Type": "AWS::Lambda::Permission",
        "Properties": {
            "Action": "lambda:InvokeFunction",
            "FunctionName": ref("Controller"),
            "Principal": "events.amazonaws.com",
            "SourceArn": arn("Trigger"),
        },
    }
    return {
        "AWSTemplateFormatVersion": "2010-09-09",
        "Description": "Optional isolated public aggregate verifier",
        "Parameters": p,
        "Resources": r,
        "Outputs": {
            name: {"Value": ref(name)} for name in ("Controller", "Trigger", "WorkQueue", "State", "Log")
        },
    }


if __name__ == "__main__":
    print(json.dumps(definition(), indent=2))
