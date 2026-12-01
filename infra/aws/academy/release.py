"""Check or synchronize the Academy retained-volume release template locally."""
import argparse
import base64
import copy
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import zipfile

if __package__ and "." in __package__:
    from .. import deploy_release
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    import deploy_release

HERE = Path(__file__).resolve().parent
GIT_SHA = r"[0-9a-f]{40}"
KEY = "releases/{revision}/${ArtifactSha256}/code-release.zip"
BUCKET_ARN = "arn:${AWS::Partition}:s3:::${ArtifactBucket}/"
BUCKET_URL = "https://${ArtifactBucket}.s3.${AWS::Region}.${AWS::URLSuffix}/"
LOADER = "'\nprintf '%s' '{}' | base64 -d | gzip -d >/run/drivemate-cloud-bootstrap.sh\nbash /run/drivemate-cloud-bootstrap.sh\n"
SOURCE_EXPORT = "'\nexport SOURCE_REVISION='{}'\nexport DATA_VOLUME_ID='"
JAR = "backend-spring/target/drivemate-api-0.2.0.jar"


def expect(condition, message):
    if not condition:
        raise ValueError(message)


def key(revision):
    return KEY.replace("{revision}", revision)


def pinned_revision(value, pattern, label):
    match = re.fullmatch(re.escape(pattern).replace(re.escape("{revision}"), f"({GIT_SHA})"), value)
    if not match:
        raise ValueError(f"Invalid {label} release binding")
    return match[1]


def gzip_blob(content):
    # GzipFile fixes the OS byte across Linux, macOS and Python versions.
    compressed = io.BytesIO()
    with gzip.GzipFile(fileobj=compressed, mode="wb", filename="", mtime=0, compresslevel=9) as f:
        f.write(content)
    return base64.b64encode(compressed.getvalue()).decode("ascii")


def release_fields(template):
    resources = template["Resources"]
    policy = resources["PrivateArtifactRead"]["Properties"]
    expect(policy["Bucket"] == {"Ref": "ArtifactBucket"}, "Unexpected artifact bucket reference")
    matches = [s for s in policy["PolicyDocument"]["Statement"] if s.get("Sid") == "ReadOneArtifactInsideOriginNetwork"]
    expect(len(matches) == 1, "Expected one immutable artifact grant")
    expect(matches[0].get("Effect") == "Allow" and matches[0].get("Action") == "s3:GetObject",
           "The artifact grant must allow read access")
    resource = matches[0]["Resource"]
    expect(isinstance(resource, dict), "Expected one immutable artifact ARN")
    policy_revision = pinned_revision(resource["Fn::Sub"], BUCKET_ARN + KEY, "S3 policy")

    separator, parts = resources["Origin"]["Properties"]["UserData"]["Fn::Base64"]["Fn::Join"]
    expect(separator == "" and len(parts) == 9, "Unexpected EC2 user-data wrapper")
    expect(parts[0].endswith("export ARTIFACT_URL='") and parts[2] == "'\nexport ARTIFACT_SHA256='" and
           parts[3] == {"Ref": "ArtifactSha256"}, "EC2 must use the ArtifactSha256 parameter")
    expect(parts[4] == "'\nexport PUBLIC_ORIGIN='" and parts[5] == {"Fn::GetAtt": ["Api", "ApiEndpoint"]} and
           parts[7] == template["Outputs"]["DataVolumeId"]["Value"], "Unexpected origin or data-volume binding")
    url_revision = pinned_revision(parts[1]["Fn::Sub"], BUCKET_URL + KEY, "EC2 download")
    source_revision = pinned_revision(parts[6], SOURCE_EXPORT.format("{revision}"), "EC2 source")
    blob_pattern = re.escape(LOADER).replace(re.escape("{}"), "([A-Za-z0-9+/=]+)")
    match = re.fullmatch(blob_pattern, parts[8])
    expect(match is not None, "Unexpected embedded bootstrap invocation")
    return resource, parts, match[1], (source_revision, url_revision, policy_revision)


def check_archive(archive, revision, checksum):
    # Match the download/extraction limits of origin-bootstrap.sh before reading payloads.
    expect(archive.stat().st_size <= 256 * 1024**2, "Archive exceeds the Academy download limit")
    with zipfile.ZipFile(archive) as bundle:
        infos = bundle.infolist()
        expect(len(infos) <= 4096 and bundle.getinfo("code-release.json").file_size <= 2 * 1024**2,
               "Archive or manifest exceeds the Academy entry limit")
        selected = [info for info in infos if info.filename == JAR or info.filename.startswith("dist/")]
        expect(sum(info.file_size for info in selected) <= 256 * 1024**2, "Extracted Academy payload is too large")
        for info in selected:
            name = info.filename
            expect(info.file_size <= 96 * 1024**2 and re.fullmatch(r"[A-Za-z0-9@_./+()-]+", name)
                   and all(part not in {"", ".", ".."} for part in name.split("/")),
                   "Archive has a member unsupported by the Academy installer")
    manifest = deploy_release.inspect_archive(archive, revision, checksum)
    expect(manifest.get("private_data_included") is False, "Academy requires a code-only release manifest")


def reconcile(template, bootstrap, revision=None, sync=False):
    resource, parts, old_blob, pins = release_fields(template)
    revision = deploy_release.revision_value(revision or pins[0])
    expect(bootstrap.startswith(b"#!/bin/bash\n"), "Bootstrap must be a Bash script with LF line endings")
    blob = gzip_blob(bootstrap) if sync else old_blob
    # Reserve actual maximum supported bucket/FQDN/revision/volume parameter widths.
    example = "".join([parts[0], BUCKET_URL.replace("${ArtifactBucket}", "b" * 63).replace("${AWS::Region}", "us-east-1")
                       .replace("${AWS::URLSuffix}", "amazonaws.com") + key(revision).replace("${ArtifactSha256}", "0" * 64),
                       parts[2], "0" * 64, parts[4], "https://" + "a" * 24 + ".execute-api.us-east-1.amazonaws.com",
                       SOURCE_EXPORT.format(revision), "vol-" + "f" * 17, LOADER.format(blob)])
    expect(len(example.encode()) <= 16 * 1024, "EC2 user data would exceed the 16 KiB limit")
    if sync:
        resource["Fn::Sub"] = BUCKET_ARN + key(revision)
        parts[1]["Fn::Sub"] = BUCKET_URL + key(revision)
        parts[6] = SOURCE_EXPORT.format(revision)
        parts[8] = LOADER.format(blob)
    else:
        expect(all(p == revision for p in pins), "The requested revision, S3 grant, download URL and SOURCE_REVISION differ")
        with gzip.GzipFile(fileobj=io.BytesIO(base64.b64decode(old_blob, validate=True))) as payload:
            expect(payload.read(len(bootstrap) + 1) == bootstrap,
                   "Embedded bootstrap differs from the canonical shell; run sync and review the diff")
    return revision


def template_digest(template, bootstrap_digest):
    # The deployment audit substitutes the clear installer digest for gzip bytes.
    normalized = copy.deepcopy(template)
    _, parts, _, _ = release_fields(normalized)
    parts[8] = LOADER.format(bootstrap_digest)
    canonical = json.dumps(normalized, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(canonical).hexdigest()


def atomic_write(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        name = Path(tmp.name)
        try:
            os.fchmod(tmp.fileno(), stat.S_IMODE(path.stat().st_mode))
            tmp.write(content)
            tmp.flush()
            os.fsync(tmp.fileno())
        except BaseException:
            name.unlink(missing_ok=True)
            raise
    try:
        os.replace(name, path)
    finally:
        name.unlink(missing_ok=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""Run from the repository using Python 3.11 or newer.
  python3 infra/aws/academy/release.py check
  python3 infra/aws/academy/release.py sync --revision "$SOURCE_REVISION"
  python3 infra/aws/academy/release.py check --revision "$SOURCE_REVISION" \\
      --archive /private/release/code-release.zip --sha256 "$VERIFIED_ZIP_SHA256"

Edit origin-bootstrap.sh, run sync, review the template diff, then run check.
For an artifact check, use the independently recorded SHA from the trusted build.
Pass the returned checksum to CloudFormation as ArtifactSha256. The command
reads local files, and sync writes only the selected template. Compare the
normalized template digest with a separately observed deployment audit.""")
    parser.add_argument("action", choices=("check", "sync"), help="check source and pins, or synchronize the template")
    parser.add_argument("--template", type=Path, default=HERE / "retained-volume-template.json", help="CloudFormation template JSON")
    parser.add_argument("--bootstrap", type=Path, default=HERE / "origin-bootstrap.sh", help="canonical EC2 installer shell")
    parser.add_argument("--revision", help="40-character application Git SHA; defaults to the template's SOURCE_REVISION")
    parser.add_argument("--archive", type=Path, help="optional local AWS-built code-release.zip")
    parser.add_argument("--sha256", help="expected archive checksum from the selected build")
    args = parser.parse_args(argv)
    if (args.archive is None) != (args.sha256 is None):
        parser.error("--archive and --sha256 must be supplied together")
    try:
        original = args.template.read_bytes()
        template = json.loads(original)
        bootstrap = args.bootstrap.read_bytes()
        revision = reconcile(template, bootstrap, args.revision, args.action == "sync")
        if args.archive:
            check_archive(args.archive, revision, args.sha256)
        changed = template != json.loads(original)
        if args.action == "sync" and changed:
            atomic_write(args.template, (json.dumps(template, indent=2, ensure_ascii=False) + "\n").encode())
        bootstrap_digest = hashlib.sha256(bootstrap).hexdigest()
        result = {"source_revision": revision, "bootstrap_sha256": bootstrap_digest,
                  "normalized_template_sha256": template_digest(template, bootstrap_digest),
                  "template_updated": changed, "archive_verified": bool(args.archive)}
        if args.archive:
            result.update(ArtifactSha256=args.sha256, artifact_key=key(revision).replace("${ArtifactSha256}", args.sha256))
        print(json.dumps(result))
    except (OSError, EOFError, ValueError, KeyError, TypeError, AttributeError, zipfile.BadZipFile) as exc:
        parser.exit(1, f"Academy release check failed: {exc}\n")


if __name__ == "__main__":
    main()
