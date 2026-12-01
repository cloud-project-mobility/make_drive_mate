import base64
import copy
import gzip
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
import zipfile

if __package__:
    from . import release
else:
    import release


def read_template():
    return json.loads((release.HERE / "retained-volume-template.json").read_bytes())


class AcademyReleaseTests(unittest.TestCase):
    def test_checked_in_template_matches_clear_installer(self):
        template = read_template()
        bootstrap = (release.HERE / "origin-bootstrap.sh").read_bytes()
        release.reconcile(template, bootstrap)
        _, _, blob, pins = release.release_fields(template)
        self.assertEqual(gzip.decompress(base64.b64decode(blob)), bootstrap)
        self.assertEqual(len(set(pins)), 1)

    def test_sync_changes_only_release_bindings_and_is_idempotent(self):
        template = read_template()
        original = copy.deepcopy(template)
        bootstrap = b"#!/bin/bash\nprintf test\\n\n"
        revision = "1" * 40
        with self.assertRaisesRegex(ValueError, "bootstrap"):
            release.reconcile(template, bootstrap)
        with self.assertRaisesRegex(ValueError, "revision"):
            release.reconcile(template, bootstrap, revision)
        release.reconcile(template, bootstrap, revision, sync=True)
        resource, parts, blob, pins = release.release_fields(template)
        self.assertEqual(pins, (revision,) * 3)
        self.assertEqual(gzip.decompress(base64.b64decode(blob)), bootstrap)
        # Reverting precisely these nodes must restore every other infrastructure setting.
        restored = copy.deepcopy(template)
        old_resource, old_parts, _, _ = release.release_fields(original)
        restored_resource, restored_parts, _, _ = release.release_fields(restored)
        restored_resource.update(old_resource)
        for i in (1, 6, 8):
            restored_parts[i] = old_parts[i]
        self.assertEqual(restored, original)
        self.assertIn(revision, resource["Fn::Sub"])
        self.assertIn("${ArtifactSha256}", parts[1]["Fn::Sub"])
        stable = copy.deepcopy(template)
        release.reconcile(template, bootstrap, revision, sync=True)
        self.assertEqual(template, stable)

    def test_equivalent_gzip_headers_have_the_same_deployment_digest(self):
        template = read_template()
        bootstrap = (release.HERE / "origin-bootstrap.sh").read_bytes()
        digest = hashlib.sha256(bootstrap).hexdigest()
        expected = release.template_digest(template, digest)
        _, parts, _, _ = release.release_fields(template)
        different = base64.b64encode(gzip.compress(bootstrap, compresslevel=5, mtime=123)).decode("ascii")
        parts[8] = release.LOADER.format(different)
        release.reconcile(template, bootstrap)
        self.assertEqual(release.template_digest(template, digest), expected)
        changed = copy.deepcopy(template)
        changed["Description"] += " changed"
        self.assertNotEqual(release.template_digest(changed, digest), expected)

    def test_stale_pin_and_unsafe_download_paths_are_rejected(self):
        template = read_template()
        bootstrap = (release.HERE / "origin-bootstrap.sh").read_bytes()
        resource, parts, _, _ = release.release_fields(template)
        resource["Fn::Sub"] = release.BUCKET_ARN + release.key("1" * 40)
        with self.assertRaisesRegex(ValueError, "differ"):
            release.reconcile(template, bootstrap)
        parts[1] = {"Fn::Sub": "https://other.invalid/release.zip"}
        with self.assertRaisesRegex(ValueError, "download"):
            release.reconcile(template, bootstrap, sync=True)

    def test_cli_checks_trusted_archive_and_refuses_partial_sync(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            template = root / "stack.json"
            template.write_bytes((release.HERE / "retained-volume-template.json").read_bytes())
            archive = root / "code-release.zip"
            revision = "2" * 40
            members = {n: b"fixture" for n in (*release.deploy_release.SINGLE_FILES, "dist/index.html",
                "backend/scripts/onbid_worker.py", "backend/scripts/document_rag.py")}
            manifest = {"schema_version": "drivemate-code-release-v1", "source_revision": revision,
                        "files": {n: hashlib.sha256(v).hexdigest() for n, v in members.items()},
                        "private_data_included": False}

            def package():
                with zipfile.ZipFile(archive, "w") as bundle:
                    for name, value in members.items():
                        bundle.writestr(name, value)
                    bundle.writestr("code-release.json", json.dumps(manifest))
                return hashlib.sha256(archive.read_bytes()).hexdigest()

            def invoke(action, checksum):
                stdout = io.StringIO()
                with redirect_stdout(stdout), redirect_stderr(io.StringIO()):
                    release.main([action, "--template", str(template), "--revision", revision,
                                  "--archive", str(archive), "--sha256", checksum])
                return json.loads(stdout.getvalue())

            checksum = package()
            original = template.read_bytes()
            with self.assertRaises(SystemExit):
                invoke("sync", "0" * 64)
            self.assertEqual(template.read_bytes(), original)
            first = invoke("sync", checksum)
            self.assertTrue(first["template_updated"])
            self.assertEqual(first["artifact_key"], f"releases/{revision}/{checksum}/code-release.zip")
            self.assertTrue(invoke("check", checksum)["archive_verified"])
            written = template.read_bytes()
            self.assertFalse(invoke("sync", checksum)["template_updated"])
            self.assertEqual(template.read_bytes(), written)

            manifest["private_data_included"] = True
            with self.assertRaises(SystemExit):
                invoke("check", package())
            manifest["private_data_included"] = False
            members["dist/index.html"] = b"unexpected"
            with self.assertRaises(SystemExit):
                invoke("check", package())


if __name__ == "__main__":
    unittest.main()
