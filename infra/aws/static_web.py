"""Stage the web part of an exact, verified CI code-release for the optional S3 origin."""
import argparse
import base64
import hashlib
import mimetypes
import zipfile

from deploy_release import inspect_archive


def key_for(name, revision):
    if name.startswith(("_expo/static/", "assets/")):
        return "web/shared/" + name
    return f"web/releases/{revision}/{name}"


def stage(archive, revision, sha256, bucket=None, region=None, s3=None):
    manifest = inspect_archive(archive, revision, sha256)
    entries = sorted((name for name in manifest["files"] if name.startswith("dist/")),
                     key=lambda name: (name == "dist/index.html", name))
    if bucket and s3 is None:
        import boto3
        s3 = boto3.client("s3", region_name=region)
    with zipfile.ZipFile(archive) as files:
        for entry in entries:
            name = entry.removeprefix("dist/")
            # Serve only the Expo web artifact. Debug maps and internal manifests are excluded.
            if not (name.startswith(("_expo/static/", "assets/")) or name in {"index.html", "favicon.ico", "favicon.png", "drive-push.js", "drive-manifest.webmanifest", "drive-icon.png"}):
                continue
            if name.endswith((".map", ".json")):
                continue
            key = key_for(name, revision)
            if bucket:
                body = files.read(entry)
                checksum = base64.b64encode(hashlib.sha256(body).digest()).decode()
                try:
                    s3.put_object(Bucket=bucket, Key=key, Body=body, ChecksumSHA256=checksum,
                                  IfNoneMatch="*", ContentType=mimetypes.guess_type(name)[0] or "application/octet-stream",
                                  CacheControl="public,max-age=31536000,immutable" if key.startswith("web/shared/")
                                  else "public,max-age=0,must-revalidate")
                except Exception as error:
                    if getattr(error, "response", {}).get("ResponseMetadata", {}).get("HTTPStatusCode") != 412:
                        raise
                    existing = s3.head_object(Bucket=bucket, Key=key, ChecksumMode="ENABLED")
                    if existing.get("ChecksumSHA256") != checksum:
                        raise ValueError("Immutable web object differs. Cutover refused.") from None
            yield key


def add_origin(template):
    """Cut over an existing distribution only after the chosen release has been staged."""
    template["Parameters"].update({
        "StaticWebBucket": {"Type": "String", "Default": "", "AllowedPattern": "(|[a-z0-9-]{3,63})",
                            "Description": "Dedicated private web bucket from static-web-bucket.json."},
        "StaticWebRevision": {"Type": "String", "Default": "", "AllowedPattern": "(|[0-9a-f]{40})",
                              "Description": "Verified initial web revision. Empty restores the app origin."},
        "StaticWebCd": {"Type": "String", "AllowedValues": ["enabled", "disabled"], "Default": "disabled",
                        "Description": "Resolve the live release from one dedicated CloudFront key value store."}})
    template["Conditions"]["UseStaticWeb"] = {"Fn::And": [
        {"Fn::Not": [{"Fn::Equals": [{"Ref": key}, ""]}]} for key in ("StaticWebBucket", "StaticWebRevision")]}
    template["Conditions"]["UseWebCd"] = {"Fn::And": [
        {"Condition": "UseStaticWeb"}, {"Fn::Equals": [{"Ref": "StaticWebCd"}, "enabled"]}]}
    resources = template["Resources"]
    config = resources["Distribution"]["Properties"]["DistributionConfig"]
    def optional(value):
        return {"Fn::If": ["UseStaticWeb", value, {"Ref": "AWS::NoValue"}]}
    def conditional(kind, props):
        return {"Type": "AWS::CloudFront::" + kind, "Condition": "UseStaticWeb", "Properties": props}
    name = lambda suffix: {"Fn::Sub": "${AWS::StackName}-" + suffix}
    resources["StaticWebOac"] = conditional("OriginAccessControl", {"OriginAccessControlConfig": {
        "Name": name("web"), "OriginAccessControlOriginType": "s3", "SigningBehavior": "always", "SigningProtocol": "sigv4"}})
    resources["WebRewrite"] = conditional("Function", {
        "Name": name("web-route"), "AutoPublish": True,
        "FunctionConfig": {"Comment": "Route Expo SPA and immutable assets to the selected release", "Runtime": "cloudfront-js-2.0"},
        "FunctionCode": {"Fn::Sub": """function handler(event) {
    var r = event.request;
    if (r.uri.startsWith('/assets/') || r.uri.startsWith('/_expo/static/')) r.uri = '/web/shared' + r.uri;
    else if (['/favicon.ico','/favicon.png','/drive-push.js','/drive-manifest.webmanifest','/drive-icon.png'].includes(r.uri)) r.uri = '/web/releases/${StaticWebRevision}' + r.uri;
    else r.uri = '/web/releases/${StaticWebRevision}/index.html';
    return r;
}"""}})
    resources["WebRevisionStore"] = {"Type": "AWS::CloudFront::KeyValueStore", "Condition": "UseWebCd",
        "Properties": {"Name": name("web-revision"), "Comment": "Deployment revision pointer for this distribution"}}
    template["Outputs"]["WebRevisionStoreArn"] = {"Condition": "UseWebCd",
        "Value": {"Fn::GetAtt": ["WebRevisionStore", "Arn"]}}
    # CD discovers the actual origin mode from the deployed API revision.
    # This prevents missing repository variables from silently leaving a pinned web app behind.
    api_env = resources["ApiTask"]["Properties"]["ContainerDefinitions"][0]["Environment"]
    api_env.extend([
        optional({"Name": "DRIVEMATE_STATIC_WEB_BUCKET", "Value": {"Ref": "StaticWebBucket"}}),
        {"Fn::If": ["UseWebCd", {"Name": "DRIVEMATE_STATIC_WEB_STORE",
                    "Value": {"Fn::GetAtt": ["WebRevisionStore", "Arn"]}}, {"Ref": "AWS::NoValue"}]}])
    rewrite = resources["WebRewrite"]["Properties"]
    rewrite["FunctionConfig"]["KeyValueStoreAssociations"] = {"Fn::If": ["UseWebCd", [
        {"KeyValueStoreARN": {"Fn::GetAtt": ["WebRevisionStore", "Arn"]}}], {"Ref": "AWS::NoValue"}]}
    pinned = rewrite["FunctionCode"]
    cd_code = """import cf from 'cloudfront';
const store = cf.kvs();
async function handler(event) {
    const r = event.request;
    if (r.uri.startsWith('/assets/') || r.uri.startsWith('/_expo/static/')) {
        r.uri = '/web/shared' + r.uri;
        return r;
    }
    const revision = await store.exists('revision') ? await store.get('revision') : '${StaticWebRevision}';
    if (!/^[0-9a-f]{40}$/.test(revision)) return {statusCode: 503, statusDescription: 'Invalid web revision'};
    const page = ['/favicon.ico','/favicon.png','/drive-push.js','/drive-manifest.webmanifest','/drive-icon.png'].includes(r.uri) ? r.uri : '/index.html';
    r.uri = '/web/releases/' + revision + page;
    return r;
}"""
    rewrite["FunctionCode"] = {"Fn::If": ["UseWebCd", {"Fn::Sub": cd_code}, pinned]}
    config["Origins"].append(optional({"Id": "Web", "DomainName": {"Fn::Sub": "${StaticWebBucket}.s3.${AWS::Region}.${AWS::URLSuffix}"},
        "OriginAccessControlId": {"Ref": "StaticWebOac"}, "S3OriginConfig": {"OriginAccessIdentity": ""}}))
    api = config["DefaultCacheBehavior"]
    config["CacheBehaviors"] = [optional({**api, "PathPattern": path}) for path in ("/api", "/api/*")]
    # CachingOptimized has a minimum TTL of one second. HTML is keyed under the immutable revision by the function.
    config["DefaultCacheBehavior"] = {"Fn::If": ["UseStaticWeb", {
        "TargetOriginId": "Web", "ViewerProtocolPolicy": "redirect-to-https", "AllowedMethods": ["GET", "HEAD"],
        "CachedMethods": ["GET", "HEAD"], "Compress": True, "CachePolicyId": "658327ea-f89d-4fab-a63d-7e88639e58f6",
        "FunctionAssociations": [{"EventType": "viewer-request", "FunctionARN": {"Fn::GetAtt": ["WebRewrite", "FunctionARN"]}}]}, api]}
    return template


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("archive", "revision", "sha256"):
        parser.add_argument("--" + flag, required=True)
    parser.add_argument("--bucket", help="When omitted only verify and list the object keys")
    parser.add_argument("--region")
    for key in stage(**vars(parser.parse_args())):
        print(key)
