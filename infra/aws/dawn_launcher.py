"""EventBridge wakes this function only in six dawn slots. Empty slots cost no ECS task."""
import hashlib
import os
from datetime import datetime, timedelta, timezone


def dispatch(event, env, sqs, ecs, now):
    slot = datetime.fromisoformat(event["time"]).astimezone(timezone.utc)
    kst = slot + timedelta(hours=9)
    if now - slot > timedelta(minutes=9) or now < slot or kst.hour not in (3, 4) or kst.minute not in (5, 25, 45):
        return "expired_or_outside_window"
    attributes = sqs.get_queue_attributes(
        QueueUrl=env["QUEUE_URL"],
        AttributeNames=["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"])["Attributes"]
    if int(attributes["ApproximateNumberOfMessages"]) == 0 or int(attributes["ApproximateNumberOfMessagesNotVisible"]) > 0:
        return "empty_or_in_flight"
    # desiredStatus RUNNING includes provisioning and pending tasks with a RUNNING desired state.
    if ecs.list_tasks(cluster=env["CLUSTER"], startedBy="drivemate-daily")["taskArns"]:
        return "worker_active"
    # Approximate queue counters can lag. Confirm there is a real message; its short
    # visibility lease expires before the independent worker's long poll ends.
    received = sqs.receive_message(QueueUrl=env["QUEUE_URL"], MaxNumberOfMessages=1,
                                   WaitTimeSeconds=2, VisibilityTimeout=5)
    if not received.get("Messages"):
        return "queue_confirmed_empty"
    token = hashlib.sha256(f'{env["CLUSTER"]}/{slot.isoformat()}'.encode()).hexdigest()
    result = ecs.run_task(cluster=env["CLUSTER"], taskDefinition=env["REVISION"],
                          clientToken=token, count=1, launchType="FARGATE", startedBy="drivemate-daily",
                          networkConfiguration={"awsvpcConfiguration": {
                              "subnets": env["SUBNETS"].split(","), "securityGroups": [env["SG"]],
                              "assignPublicIp": "ENABLED"}})
    if result.get("failures") or len(result.get("tasks", [])) != 1:
        raise RuntimeError("daily_worker_launch_failed")
    return "launched"


def handler(event, _context):
    import boto3
    return dispatch(event, os.environ, boto3.client("sqs"), boto3.client("ecs"), datetime.now(timezone.utc))
