"""Reproduce a manual-source retrieval check. Uses DriveMate's own preview CLI.

    python run.py --repo /path/to/make_drive_mate --out results.json

Default is offline. It exercises the actual hybrid retriever until it would have
to obtain a query embedding. Set --hybrid-online explicitly and provide a
valid OPENAI_API_KEY to complete those queries, with embedding charges.
"""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
CONTEXT_ONLY = {
    "Q13": "avante-ad-2016:gasoline-oil",
    "Q14": "avante-cn7-2023:cold-tires",
    "Q15": "ioniq5-ne1-2024:driving-range",
}


class EmbeddingRequired(Exception):
    """Marker for the first operation outside the offline evaluation boundary."""


def stop_before_embedding(_text):
    raise EmbeddingRequired


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--repo", required=True, type=Path)
    cli.add_argument("--out", type=Path, default=HERE / "results.json")
    cli.add_argument("--hybrid-online", action="store_true")
    args = cli.parse_args()
    base = args.repo.resolve()
    scripts = base / "backend/scripts"
    sys.path.insert(0, str(scripts))
    import vehicle_rag as vr

    source = base / "docs/vehicle-manuals.json"
    pointer_path = base / "assets/vehicle-manuals/local_collection.json"
    sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
    pointer = vr.load_pointer(pointer_path, sha(pointer_path))
    index, _ = vr.read_json(pointer_path.parent / pointer["index_relative_path"], vr.MAX_INDEX_BYTES)
    reviewed = vr.reviewed_corpus(source)
    assert reviewed["corpus_sha256"] == pointer["corpus_sha256"] == index["corpus_sha256"]
    vr.validate_public_index(index)
    cases_path = HERE / "cases.json"
    suite = json.loads(cases_path.read_text("utf-8"))
    lookup = {chunk["source_id"]: chunk for chunk in reviewed["chunks"]}
    assert len(suite["cases"]) == len({row[0] for row in suite["cases"]})
    assert all(not row[3] or row[3] in lookup for row in suite["cases"])
    key = os.environ.get("OPENAI_API_KEY", "") if args.hybrid_online else None
    if args.hybrid_online and not key:
        cli.error("--hybrid-online requires OPENAI_API_KEY")
    rows = []
    for case_id, car, question, gold, reason, tag in suite["cases"]:
        make, model, year, fuel = suite["identities"][car]
        identity = dict(make=make, model=model, model_year=year, fuel=fuel)
        if fuel is not None:
            proc = subprocess.run(
                [sys.executable, str(scripts / "vehicle_rag.py"), "preview",
                 "--manuals", str(source), "--make", make, "--model", model,
                 "--year", str(year), "--fuel", fuel, "--question", question],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                env={**os.environ, "PYTHONIOENCODING":"utf-8"}, check=True
            )
            preview = json.loads(proc.stdout)
            assert preview["ok"] and preview["result"]["method"] == "bm25-preview"
            found = preview["result"]["sources"]
            source_path = "vehicle_rag.py preview"
        else:
            # The preview CLI requires --fuel. A missing registered fuel is valid
            # on the assistant API, so use its actual filter/lexical functions.
            eligible = [ch for ch in reviewed["chunks"] if vr.applies(ch["applicability"], identity)]
            ranking = vr.manual_ranking(question, eligible)
            found = [vr.source_view(lookup[sid]) for sid, _ in ranking[:3]]
            source_path = "applies + manual_ranking (null fuel)"
        ids = [item["source_id"] for item in found]
        target = gold or CONTEXT_ONLY.get(case_id)
        rank = ids.index(target) + 1 if target and target in ids else None
        if gold:
            finding = "top1" if rank == 1 else "top3" if rank else "miss"
        elif case_id in CONTEXT_ONLY:
            finding = "context_without_requested_value" if rank else "no_relevant_context"
        else:
            finding = "empty" if not ids else "unexpected_candidate"
        # Keep the exact same ranker, question, and reviewed collection. This
        # counterfactual omits only the registered-vehicle applicability filter.
        unfiltered_ids = [sid for sid, _ in vr.manual_ranking(question, reviewed["chunks"])[:3]]
        other_vehicle = (
            bool(unfiltered_ids)
            and not vr.applies(lookup[unfiltered_ids[0]]["applicability"], identity)
        )
        try:
            result = vr.retrieve(question, identity, pointer, "local", key, index=index,
                                 embedder=None if args.hybrid_online else stop_before_embedding)
            hybrid = {"status":result["status"],
                      "source_ids":[s["source_id"] for s in result["sources"]]}
        except EmbeddingRequired:
            hybrid = {"status":"requires_query_embedding","source_ids":None}
        evidence = [{"source_id":item["source_id"], "section":item["section"], "page":item["page"],
                     "source_uri":item["source_uri"]} for item in found]
        rows.append({"id":case_id,"vehicle":car,"question":question,"tag":tag,
                     "gold":gold,"basis":reason,"related_source":CONTEXT_ONLY.get(case_id),
                     "method":source_path,"top3":evidence,"rank":rank,"lexical_result":finding,
                     "without_vehicle_filter":{"source_ids":unfiltered_ids,
                                               "top1_outside_registered_scope":other_vehicle},
                     "hybrid":hybrid})
    positives = [r for r in rows if r["gold"]]
    no_doc = [r for r in rows if not r["gold"] and not r["related_source"]]
    context = [r for r in rows if r["related_source"]]
    output = {
        "git_commit":subprocess.check_output(["git","-C",str(base),"rev-parse","HEAD"], text=True).strip(),
        "python":sys.version.split()[0],"case_sha256":sha(cases_path),
        "source_sha256":sha(source),"pointer_sha256":sha(pointer_path),
        "corpus_sha256":pointer["corpus_sha256"],"document_count":len(index["documents"]),
        "chunk_count":len(index["chunks"]),
        "manual_configurations":len(json.loads(source.read_text("utf-8"))),
        "test_vehicle_inputs":len(suite["identities"]),
        "source_catalog":{
            sid:{"section":ch["section"],"page":ch["page"],"source_uri":ch["source_uri"],
                 "indexed_summary_opening":ch["quote"][:45]}
            for sid, ch in lookup.items()
        },
        "summary":{
            "questions":len(rows),"supported":len(positives),
            "hit_at_1":sum(r["rank"]==1 for r in positives),
            "hit_at_3":sum(bool(r["rank"]) for r in positives),
            "no_relevant_document_cases":len(no_doc),
            "no_relevant_document_empty":sum(not r["top3"] for r in no_doc),
            "unanswerable_specific_value_with_related_section":len(context),
            "related_section_in_top3":sum(bool(r["rank"]) for r in context),
            "ablation_supported_top1_without_vehicle_filter":sum(
                r["without_vehicle_filter"]["source_ids"][:1] == [r["gold"]] for r in positives
            ),
            "ablation_supported_top3_without_vehicle_filter":sum(
                r["gold"] in r["without_vehicle_filter"]["source_ids"] for r in positives
            ),
            "ablation_inapplicable_first_hit_all":sum(
                r["without_vehicle_filter"]["top1_outside_registered_scope"] for r in rows
            ),
            "hybrid_status_counts":dict(Counter(r["hybrid"]["status"] for r in rows)),
            "query_embedding_calls_enabled":args.hybrid_online,"answer_model_calls":0,
        },
        "records":rows
    }
    args.out.write_text(json.dumps(output,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps(output["summary"],ensure_ascii=True))


if __name__ == "__main__":
    main()
