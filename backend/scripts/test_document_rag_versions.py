"""Synthetic rankings and model-release pairs. No paid requests or private text."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import document_rag as rag


class RagVersionsTest(unittest.TestCase):
    def corpus(self):
        def row(key, text, status, model=None):
            return {
                "source_id": key,
                "document_id": key,
                "status": status,
                "model_sha256": model,
                "parent_id": key,
                "parent_text": text,
                "quote": text,
                "document_title": "fixture",
                "location": "1",
            }

        chunks = [
            row("plan", "현재 모델 선택 훈련 오차 계획", "plan"),
            row("old", "이전 모델 선택 오차", "code_verified", "a" * 64),
            row("new", "새 모델 선택 오차", "code_verified", "b" * 64),
        ]
        return {
            "chunks": chunks,
            "vectors": [[1.0, 0.0], [0.9, 0.1], [0.8, 0.2]],
            "collection_id": "fixture",
            "corpus_sha256": "1" * 64,
        }

    def test_conflicting_plan_and_stale_results_are_removed_before_ranking(self):
        index = self.corpus()
        with patch.dict(os.environ, {"DRIVEMATE_MODEL_SHA256": "b" * 64}):
            ranked, detail = rag.retrieve(
                "현재 모델 선택 근거는?", index, [1.0, 0.0], "local", index, evaluation=True
            )
            self.assertEqual([r["source_id"] for r in ranked], ["new"])
            self.assertEqual(
                detail["ranked_ids"], {key: ["new"] for key in ("bm25", "rrf", "vector")}
            )
        with patch.dict(os.environ, {"DRIVEMATE_MODEL_SHA256": ""}):
            ranked, detail = rag.retrieve("운영 모델의 MAE는?", index, [1.0, 0.0], "local", index)
            self.assertEqual(ranked, [])
            self.assertFalse(detail["evidence_gate_passed"])
            historical, _ = rag.retrieve("계획서의 모델 선택은?", index, [1.0, 0.0], "local", index)
            self.assertIn("plan", [r["source_id"] for r in historical])

    def test_metrics_bytes_and_model_must_match_same_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw = b'{"selected_model":"fixture"}'
            (root / "metrics.json").write_bytes(raw)
            (root / "model_bundle.joblib").write_bytes(b"fixture-bytes-never-deserialized")
            model_hash = rag.digest((root / "model_bundle.joblib").read_bytes())
            manifest = root / "release.json"
            manifest.write_text(
                json.dumps(
                    {
                        "file_sha256": {
                            "model/model_bundle.joblib": model_hash,
                            "model/metrics.json": rag.digest(raw),
                        }
                    }
                )
            )
            self.assertEqual(rag.model_metrics(root, manifest), (raw, model_hash))
            (root / "metrics.json").write_bytes(b"{}")
            with self.assertRaises(ValueError):
                rag.model_metrics(root, manifest)

    def test_evaluation_compares_all_rankers_and_reports_llm_as_unmeasured(self):
        index = self.corpus()
        index["vectors"] = [v + [0.0] * (rag.DIMENSIONS - len(v)) for v in index["vectors"]]
        questions = (("과거 예전 모델 선택 근거", "old", "선택 오차"),)
        vecs = [[1.0] + [0.0] * (rag.DIMENSIONS - 1)] * (1 + len(rag.UNANSWERABLE_QUESTIONS))
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(rag, "embed", return_value=(vecs, {})) as embed,
            patch.object(rag, "EVALUATION_QUESTIONS", questions),
            patch.object(rag, "ALTERNATIVES", {questions[0][0]: (("new", "선택 오차"),)}),
        ):
            report = rag.evaluate(index, index, {"api_key": "fixture"}, Path(tmp))
            self.assertEqual(set(report["source_ranking_comparison"]), {"bm25", "vector", "rrf"})
            self.assertEqual(report["source_ranking_comparison"]["rrf"]["n"], 1)
            self.assertIsNone(report["unanswerable_abstention_rate"])
            self.assertEqual(report["answer_checks"], [])
            embed.assert_called_once()
            cache = next(Path(tmp).glob("eval-vectors-*.json"))
            value = json.loads(cache.read_text())
            value["dimensions"] = 12
            cache.write_text(json.dumps(value))
            with self.assertRaisesRegex(ValueError, "metadata mismatch"):
                rag.evaluate(index, index, {}, Path(tmp))
            embed.assert_called_once()
