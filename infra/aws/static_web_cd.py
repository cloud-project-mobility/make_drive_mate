"""Coordinate a verified ECS release with the optional immutable S3 web release."""
import argparse
import json
import os
from pathlib import Path
import re
import sys

from deploy_ecs import aws_client, image_value, service_state, stable_revision, wait_stable
from deploy_release import revision_value
from static_web import stage


def save(path, value):
    Path(path).write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def discover(ecs, cluster, service):
    current = service_state(ecs, cluster, service)
    arn = current["taskDefinition"]
    if not stable_revision(current, arn):
        raise RuntimeError("API service is changing.")
    task = ecs.describe_task_definition(taskDefinition=arn)["taskDefinition"]
    api = next(c for c in task["containerDefinitions"] if c["name"] == "api")
    env = {pair["name"]: pair["value"] for pair in api.get("environment", [])}
    bucket, store = env.get("DRIVEMATE_STATIC_WEB_BUCKET"), env.get("DRIVEMATE_STATIC_WEB_STORE")
    if not bucket and not store:
        return {"mode": "app"}
    if not bucket or not re.fullmatch(r"[a-z0-9-]{3,63}", bucket) or not store or not re.fullmatch(
            r"arn:aws:cloudfront::[0-9]{12}:key-value-store/[a-f0-9-]{36}", store):
        raise ValueError("Pinned static origin needs CD cutover or a coordinated operator deployment.")
    return {"mode": "static", "bucket": bucket, "store": store, "starting_task": arn, "starting_image": image_value(api["image"])}


def verify_predecessor(ecr, repository, live_image, previous, target):
    def digest_for(tag):
        details = ecr.describe_images(repositoryName=repository, imageIds=[{"imageTag": tag}])["imageDetails"]
        if len(details) != 1:
            raise ValueError("Web release is missing its immutable ECR tag.")
        return details[0]["imageDigest"]
    live = live_image.rsplit("@", 1)[1]
    if live == digest_for(previous):
        return "paired"
    if live == digest_for(target):
        return "repair_web_after_completed_api_rollout"
    raise RuntimeError("Live API image does not correspond to the active or requested web revision.")


def pointer(client, arn):
    etag = client.describe_key_value_store(KvsARN=arn)["ETag"]
    value = client.get_key(KvsARN=arn, Key="revision")["Value"]
    if client.describe_key_value_store(KvsARN=arn)["ETag"] != etag:
        raise RuntimeError("Concurrent web revision update.")
    return etag, revision_value(value)


def change(client, arn, etag, revision):
    return client.put_key(KvsARN=arn, IfMatch=etag, Key="revision", Value=revision_value(revision))["ETag"]


def promote(client, ecs, cluster, service, journal, rollout, path):
    arn = journal["store"]
    new = journal["source_revision"]
    old = journal["previous_revision"]
    etag = journal["previous_etag"]
    if (rollout.get("status") not in {"healthy", "already_deployed"} or rollout.get("source_revision") != new
            or rollout.get("previous_task_definition") != journal["starting_task"]):
        raise ValueError("Web and ECS release evidence differ.")
    target = rollout["task_definition"]
    def healthy():
        return stable_revision(service_state(ecs, cluster, service), target)
    if not healthy():
        raise RuntimeError("API revision changed before web promotion.")
    rollback_allowed = False
    try:
        initial = pointer(client, arn)
        if initial != (etag, old):
            raise RuntimeError("Current pointer differs from captured predecessor.")
        accepted = change(client, arn, etag, new) if old != new else etag
        rollback_allowed = old != new and journal["starting_task"] != target and journal["predecessor_mode"] == "paired"
    except Exception:
        # Resolve an ambiguous successful PutKey before interpreting it as a rollout failure.
        current, value = pointer(client, arn)
        if value == new:
            accepted = current
        elif (current, value) == (etag, old) and healthy():
            if journal["starting_task"] != target:
                ecs.update_service(cluster=cluster, service=service, taskDefinition=journal["starting_task"])
                wait_stable(ecs, cluster, service, journal["starting_task"])
                journal["status"] = "api_restored_web_unchanged"
            else:
                journal["status"] = "retry_web_promotion"
            save(path, journal)
            raise RuntimeError("Web promotion failed, see the recorded API and web state.") from None
        else:
            raise RuntimeError("Web or API was superseded; reconcile the recorded revision.") from None
    journal.update(status="web_published", published_etag=accepted, rollback_allowed=rollback_allowed)
    save(path, journal)
    if pointer(client, arn) != (accepted, new):
        raise RuntimeError("Web revision changed during postcheck.")
    if not healthy():
        # A concurrent API change makes a blind web rollback unsafe. The operator may
        # already be publishing the matching web. Only an explicit paired restore may follow.
        journal["status"] = "api_changed_after_web_update"
        save(path, journal)
        raise RuntimeError("API revision changed after web promotion.")
    journal["status"] = "paired_control_plane_verified"
    journal["task_definition"] = target
    save(path, journal)


def restore(client, ecs, cluster, service, journal, path):
    # Restore only after API rollback to the recorded predecessor has completed.
    if not journal.get("rollback_allowed"):
        raise RuntimeError("This run cannot prove exclusive web promotion and a previous matching API.")
    if not stable_revision(service_state(ecs, cluster, service), journal["starting_task"]):
        raise RuntimeError("Restore the recorded API predecessor before returning web traffic.")
    if pointer(client, journal["store"]) != (journal["published_etag"], journal["source_revision"]):
        raise RuntimeError("Web revision changed; refusing to overwrite it.")
    restored = change(client, journal["store"], journal["published_etag"], journal["previous_revision"])
    if pointer(client, journal["store"]) != (restored, journal["previous_revision"]):
        raise RuntimeError("Web restoration not confirmed.")
    journal["status"] = "paired_predecessor_restored"
    save(path, journal)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("discover", "stage", "promote", "restore"))
    parser.add_argument("--journal", required=True, type=Path)
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--revision")
    parser.add_argument("--sha256")
    parser.add_argument("--ecs-report", type=Path)
    args = parser.parse_args()
    region, cluster, service = (os.environ[key] for key in ("AWS_REGION", "ECS_CLUSTER", "ECS_SERVICE"))
    ecs = aws_client("ecs", region)
    if args.action == "discover":
        data = discover(ecs, cluster, service)
        save(args.journal, data)
        if os.environ.get("GITHUB_OUTPUT"):
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                output.write("mode=" + data["mode"] + "\n")
        print(data["mode"])
        return
    data = json.loads(args.journal.read_bytes())
    if data.get("mode") != "static":
        raise ValueError("Expected a reviewed static release journal.")
    kv = aws_client("cloudfront-keyvaluestore", region)
    if args.action == "stage":
        revision_value(args.revision)
        etag, previous = pointer(kv, data["store"])
        data["predecessor_mode"] = verify_predecessor(aws_client("ecr", region), os.environ["ECR_REPOSITORY"],
                                                      data["starting_image"], previous, args.revision)
        keys = list(stage(args.archive, args.revision, args.sha256, data["bucket"], region))
        data.update(status="staged", source_revision=args.revision, archive_sha256=args.sha256,
                    previous_revision=previous, previous_etag=etag, staged_count=len(keys))
        save(args.journal, data)
    elif args.action == "promote":
        promote(kv, ecs, cluster, service, data, json.loads(args.ecs_report.read_bytes()), args.journal)
    else:
        restore(kv, ecs, cluster, service, data, args.journal)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("Static web CD failed:", type(error).__name__, file=sys.stderr)
        sys.exit(1)
