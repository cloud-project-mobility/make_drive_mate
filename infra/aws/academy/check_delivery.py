"""Read-only HTTPS check for the Academy SPA, its entry bundle and the public API."""

import argparse
import gzip
import hashlib
import io
import json
import re
import sys
from html.parser import HTMLParser
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


MAX_BYTES = 16 * 1024 * 1024
ENTRY = re.compile(r"/_expo/static/js/web/entry-[0-9a-f]{32}\.js")


class EntryParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.entries = []

    def handle_starttag(self, tag, attributes):
        source = dict(attributes).get("src")
        if tag == "script" and source and ENTRY.fullmatch(source):
            self.entries.append(source)


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def require(condition, message):
    if not condition:
        raise ValueError(message)


def limited_read(stream):
    data = stream.read(MAX_BYTES + 1)
    require(len(data) <= MAX_BYTES, "Response exceeds the verification size limit")
    return data


def verify(origin, expected_entry=None):
    url = urlsplit(origin)
    require(url.scheme == "https" and url.hostname and not url.username and not url.password
            and url.path in ("", "/") and not url.query and not url.fragment,
            "Supply an HTTPS origin without credentials, path or query")
    origin = origin.rstrip("/")
    client = build_opener(NoRedirects())

    def fetch(path, status, encoding="identity"):
        request = Request(origin + path, headers={"Accept-Encoding": encoding})
        try:
            response = client.open(request, timeout=30)
        except HTTPError as error:
            response = error
        with response:
            require(response.status == status, f"{path} returned {response.status}, expected {status}")
            require(response.headers.get("X-Content-Type-Options") == "nosniff"
                    and response.headers.get("Referrer-Policy") == "no-referrer",
                    f"Expected security headers on {path}")
            return response.headers, limited_read(response)

    index, html = fetch("/", 200)
    require(index.get_content_type() == "text/html" and index.get("Cache-Control") == "no-cache",
            "HTML must revalidate")
    parser = EntryParser()
    parser.feed(html.decode())
    require(len(parser.entries) == 1, "Expected one content-hashed Expo entry script")
    path = parser.entries[0]
    plain, code = fetch(path, 200)
    compressed, encoded = fetch(path, 200, "gzip")
    for headers in (plain, compressed):
        directives = {value.strip().lower() for value in headers.get("Cache-Control", "").split(",")}
        require({"public", "max-age=31536000", "immutable"} <= directives,
                "Content-hashed JavaScript must be immutable")
        require(headers.get_content_type() in ("application/javascript", "text/javascript"),
                "Expected JavaScript content type")
        require("accept-encoding" in {v.strip().lower() for v in headers.get("Vary", "").split(",")},
                "JavaScript must vary by Accept-Encoding")
    require(plain.get("Content-Encoding", "identity") == "identity" and compressed.get("Content-Encoding") == "gzip",
            "Expected identity and gzip representations")
    with gzip.GzipFile(fileobj=io.BytesIO(encoded)) as stream:
        require(limited_read(stream) == code and len(encoded) < len(code),
                "Compressed JavaScript must decode to the exact smaller-transfer equivalent")
    digest = hashlib.sha256(code).hexdigest()
    if expected_entry is not None:
        require(digest == expected_entry, "Entry differs from the expected SHA-256")

    api, health = fetch("/api/v1/health", 200)
    require(json.loads(health).get("status") == "ok" and api.get("Cache-Control") == "no-store",
            "API must be healthy and uncacheable")
    unauth, _ = fetch("/api/v1/auth/me", 401)
    missing, _ = fetch("/_expo/static/js/web/entry-" + "0" * 32 + ".js", 404)
    require(all(headers.get("Cache-Control") == "no-store" for headers in (unauth, missing)),
            "Account responses and missing assets must be uncacheable")
    return {"entry_sha256": digest, "identity_bytes": len(code), "gzip_bytes": len(encoded),
            "saved_bytes": len(code) - len(encoded), "result": "passed"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="Public HTTPS origin of the running Academy deployment")
    parser.add_argument("--entry-sha256", help="Pin the decoded entry to a known Expo build")
    args = parser.parse_args()
    try:
        result = verify(args.origin, args.entry_sha256)
    except (ValueError, OSError, URLError, EOFError) as error:
        print(str(error), file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
