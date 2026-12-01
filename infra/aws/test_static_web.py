import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from deploy_release import package, SINGLE_FILES
from static_web import stage
import static_web_cd as cd


class FakeStore:
    def __init__(self):
        self.revision, self.etag = "a" * 40, 1
        self.fail = False

    def describe_key_value_store(self, **_):
        return {"ETag": str(self.etag)}

    def get_key(self, **_):
        return {"Value": self.revision}

    def put_key(self, IfMatch, Value, **_):
        if self.fail or IfMatch != str(self.etag):
            raise RuntimeError("CAS failed")
        self.etag += 1
        self.revision = Value
        return {"ETag": str(self.etag)}


class StaticTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.old, self.new = "a"*40, "b"*40
        self.journal = {"source_revision": self.new, "previous_revision": self.old, "predecessor_mode": "paired",
                        "store": "store", "previous_etag": "1", "starting_task": "old-task"}
        self.rollout = {"source_revision": self.new, "task_definition": "new-task", "previous_task_definition": "old-task",
                        "status": "healthy"}
        self.store, self.ecs = FakeStore(), Mock()
        self.jpath = self.root/"journal.json"

    def publish(self):
        cd.promote(self.store, self.ecs, "cluster", "api", self.journal, self.rollout, self.jpath)

    def test_immutable_staging_checks_collision_and_skips_private_files(self):
        for name in (*SINGLE_FILES, "backend/scripts/onbid_worker.py", "backend/scripts/document_rag.py", "dist/index.html",
                     "dist/_expo/static/x.js", "dist/assets/m.png", "dist/metadata.json", "dist/_expo/static/x.js.map"):
            file = self.root / name
            file.parent.mkdir(exist_ok=True,parents=True)
            file.write_text("fixture " + name)
        archive = package(self.root, self.root/"out", self.new)
        s3 = Mock()
        args = [self.root/"out/code-release.zip", self.new, archive["archive_sha256"], "bucket", "region", s3]
        keys = list(stage(*args))
        self.assertEqual(keys, ["web/shared/_expo/static/x.js","web/shared/assets/m.png",f"web/releases/{self.new}/index.html"])
        self.assertTrue(all(call.kwargs["IfNoneMatch"] == "*" for call in s3.put_object.call_args_list))
        class Exists(Exception):
            response = {"ResponseMetadata":{"HTTPStatusCode":412}}
        s3.put_object.side_effect = Exists()
        s3.head_object.return_value = {"ChecksumSHA256":"different"}
        with self.assertRaisesRegex(ValueError,"Immutable web object differs"):
            list(stage(*args))
        with self.assertRaisesRegex(ValueError, "checksum"):
            list(stage(args[0], self.new, "0"*64))

    @patch("static_web_cd.service_state")
    @patch("static_web_cd.stable_revision",return_value=True)
    def test_pair_healthy_then_restore_exact_predecessor(self,*_):
        self.publish()
        self.assertEqual(self.store.revision,self.new)
        self.assertEqual(json.loads(self.jpath.read_text())["status"],"paired_control_plane_verified")
        cd.restore(self.store,self.ecs,"cluster","api",self.journal,self.jpath)
        self.assertEqual(self.store.revision,self.old)

    @patch("static_web_cd.service_state")
    @patch("static_web_cd.stable_revision",return_value=True)
    def test_later_operator_change_never_overwritten(self,*_):
        self.publish()
        self.store.revision, self.store.etag = "c"*40, 3
        with self.assertRaises(RuntimeError):
            cd.restore(self.store,self.ecs,"cluster","api",self.journal,self.jpath)
        with self.assertRaises(RuntimeError):
            self.publish()
        self.assertEqual(self.store.revision,"c"*40)
        self.ecs.update_service.assert_not_called()

    @patch("static_web_cd.wait_stable")
    @patch("static_web_cd.service_state")
    @patch("static_web_cd.stable_revision",return_value=True)
    def test_failed_put_reverts_only_our_healthy_api(self,*_):
        self.store.fail = True
        with self.assertRaises(RuntimeError):
            self.publish()
        self.ecs.update_service.assert_called_once_with(cluster="cluster",service="api",taskDefinition="old-task")
        self.assertEqual(self.store.revision,self.old)

    @patch("static_web_cd.service_state")
    @patch("static_web_cd.stable_revision",return_value=True)
    def test_ambiguous_put_timeout_observes_new_pointer_without_overwriting(self,*_):
        put = self.store.put_key
        def ambiguous(**args):
            put(**args)
            raise TimeoutError()
        self.store.put_key = ambiguous
        self.publish()
        self.assertFalse(self.journal["rollback_allowed"])
        self.ecs.update_service.assert_not_called()

    def test_previous_web_and_api_digests_must_match(self):
        ecr = Mock()
        def images(**kwargs):
            key = kwargs["imageIds"][0]["imageTag"]
            return {"imageDetails":[{"imageDigest":"sha256:"+hashlib.sha256(key.encode()).hexdigest()}]}
        ecr.describe_images.side_effect = images
        def image_for(tag):
            return "repo@" + images(imageIds=[{"imageTag":tag}])["imageDetails"][0]["imageDigest"]
        self.assertEqual(cd.verify_predecessor(ecr, "r", image_for(self.old), self.old, self.new), "paired")
        self.assertEqual(cd.verify_predecessor(ecr, "r", image_for(self.new), self.old, self.new),
                         "repair_web_after_completed_api_rollout")
        with self.assertRaises(RuntimeError):
            cd.verify_predecessor(ecr, "r", image_for("third"), self.old, self.new)

    @patch("static_web_cd.service_state",return_value={"taskDefinition":"api:1"})
    @patch("static_web_cd.stable_revision",return_value=True)
    def test_default_and_pinned_modes(self,*_):
        api = {"name":"api","environment":[]}
        self.ecs.describe_task_definition.return_value = {"taskDefinition":{"containerDefinitions":[api]}}
        self.assertEqual(cd.discover(self.ecs,"c","a"),{"mode":"app"})
        api["environment"].append({"name":"DRIVEMATE_STATIC_WEB_BUCKET","value":"example"})
        with self.assertRaises(ValueError):
            cd.discover(self.ecs,"c","a")
