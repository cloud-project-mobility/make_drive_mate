"""Run registered-vehicle BM25 and optional real hybrid retrieval on 120 queries.

    python run.py --repo /path/to/make_drive_mate --out results.json

Offline: every query enters the actual hybrid retrieve function; if it needs an
embedding, stop at that exact call. No substitute query vector is supplied.
Online: add --hybrid-online with OPENAI_API_KEY for billable query embeddings.
A document retriever does not generate final chat answers in either mode.
"""
import argparse
from collections import Counter
from contextlib import redirect_stdout
from pathlib import Path
import hashlib
import io
import json
import os
import subprocess
import sys
import unicodedata

HERE = Path(__file__).resolve().parent


class EmbeddingRequired(Exception):
    """The next production operation requires a query embedding."""


def stop_at_embedding(_query):
    raise EmbeddingRequired


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def top_k_metrics(rows, field):
    applicable = [r for r in rows if r["gold"]]
    positive_single = [r for r in applicable if len(r["gold"]) == 1]
    compound = [r for r in applicable if len(r["gold"]) > 1]
    return {
        "supported": len(applicable),
        "supported_with_any_expected_at_1": sum(bool(set(r["gold"]) & set(r[field][:1])) for r in applicable),
        "supported_with_any_expected_at_3": sum(bool(set(r["gold"]) & set(r[field])) for r in applicable),
        "supported_with_all_expected_at_3": sum(set(r["gold"]) <= set(r[field]) for r in applicable),
        "single_source_questions": len(positive_single),
        "single_source_hit_at_1": sum(r[field][:1] == r["gold"] for r in positive_single),
        "single_source_hit_at_3": sum(r["gold"][0] in r[field] for r in positive_single),
        "multi_source_questions": len(compound),
        "multi_source_all_at_3": sum(set(r["gold"]) <= set(r[field]) for r in compound),
        "multi_source_partial_at_3": sum(0 < len(set(r["gold"]) & set(r[field])) < len(r["gold"]) for r in compound),
        "multi_source_none_at_3": sum(not (set(r["gold"]) & set(r[field])) for r in compound),
    }


def grouped(rows):
    output = {"questions":len(rows), **top_k_metrics(rows, "top3")}
    negatives = [r for r in rows if not r["gold"]]
    output.update({
        "unsupported_queries":len(negatives),
        "unsupported_no_lexical_candidate":sum(not r["top3"] for r in negatives),
        "unsupported_has_lexical_candidate":sum(bool(r["top3"]) for r in negatives),
        "eligible_top1_violations":sum(r["filtered_top1_vehicle_mismatch"] for r in rows),
        "unfiltered_top1_vehicle_mismatches":sum(r["unfiltered_top1_vehicle_mismatch"] for r in rows),
        "hybrid_status":dict(Counter(r["hybrid"]["status"] for r in rows)),
        "ablation_no_vehicle_filter":top_k_metrics(rows, "unfiltered_top3"),
    })
    return output


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--repo", required=True, type=Path)
    cli.add_argument("--out", type=Path, default=HERE / "results.json")
    cli.add_argument("--hybrid-online", action="store_true")
    args = cli.parse_args()
    base = args.repo.resolve()
    sys.path.insert(0,str(base / "backend/scripts"))
    import vehicle_rag as vr

    key = os.environ.get("OPENAI_API_KEY","") if args.hybrid_online else None
    if args.hybrid_online and not key:
        cli.error("--hybrid-online requires OPENAI_API_KEY")
    source = base / "docs/vehicle-manuals.json"
    pointer_path = base / "assets/vehicle-manuals/local_collection.json"
    pointer = vr.load_pointer(pointer_path, digest(pointer_path))
    reviewed = vr.reviewed_corpus(source)
    index, _ = vr.read_json(pointer_path.parent / pointer["index_relative_path"],vr.MAX_INDEX_BYTES)
    vr.validate_public_index(index)
    assert reviewed["corpus_sha256"] == pointer["corpus_sha256"] == index["corpus_sha256"]
    lookup = {c["source_id"]:c for c in reviewed["chunks"]}
    fixture = json.loads((HERE / "cases.json").read_text("utf-8"))
    cases = fixture["cases"]
    assert len(cases) >= 120 and len({r[0] for r in cases}) == len(cases)
    assert len({unicodedata.normalize("NFKC",r[2]).strip().casefold() for r in cases}) == len(cases)
    records = []
    for number, (case_id, car, question, gold, basis, category) in enumerate(cases, start=1):
        gold_ids = gold if isinstance(gold, list) else [gold] if gold else []
        assert set(gold_ids) <= lookup.keys()
        make, model, year, fuel = fixture["identities"][car]
        identity = dict(make=make,model=model,model_year=year,fuel=fuel)
        vr.validate_identity(identity)
        eligible = [c for c in reviewed["chunks"] if vr.applies(c["applicability"],identity)]
        if all(v is not None for v in identity.values()):
            # Use the real, unmodified CLI main, including serialization. The
            # release CLI requires complete string arguments for all four fields.
            out = io.StringIO()
            with redirect_stdout(out):
                status = vr.main(["preview","--manuals",str(source),"--make",make,
                                 "--model",model,"--year",str(year),"--fuel",fuel,
                                 "--question",question])
            assert status == 0
            response = json.loads(out.getvalue())
            assert response["ok"] and response["result"]["method"] == "bm25-preview"
            top = [s["source_id"] for s in response["result"]["sources"]]
            entrypoint = "vehicle_rag.main(preview)"
        else:
            top = [sid for sid, _ in vr.manual_ranking(question, eligible)[:3]]
            entrypoint = "vehicle_rag.applies + manual_ranking (missing field)"
        unfiltered = [sid for sid, _ in vr.manual_ranking(question,reviewed["chunks"])[:3]]
        try:
            live = vr.retrieve(question,identity,pointer,"local",key,index,
                               embedder=None if args.hybrid_online else stop_at_embedding)
            hybrid = {"status":live["status"],"source_ids":[s["source_id"] for s in live["sources"]]}
        except EmbeddingRequired:
            hybrid = {"status":"requires_query_embedding","source_ids":None}
        # Document IDs point to short excerpts, source URIs, pages and sections
        # in the catalog below. Store ranks for each required source separately.
        record = {
            "id":case_id,"cohort":"anchor_20" if number <= 20 else "new_100","category":category,
            "vehicle":car,"question":question,"gold":gold_ids,"basis":basis,
            "lexical_entrypoint":entrypoint,"eligible_sources":len(eligible),"top3":top,
            "expected_ranks":{sid:top.index(sid)+1 if sid in top else None for sid in gold_ids},
            "unfiltered_top3":unfiltered,
            "filtered_top1_vehicle_mismatch":bool(top) and not vr.applies(lookup[top[0]]["applicability"],identity),
            "unfiltered_top1_vehicle_mismatch":bool(unfiltered) and not vr.applies(lookup[unfiltered[0]]["applicability"],identity),
            "hybrid":hybrid,
        }
        records.append(record)
    result = {
        "git_commit":subprocess.check_output(["git","-C",str(base),"rev-parse","HEAD"],text=True).strip(),
        "python_version":sys.version.split()[0],"fixture_sha256":digest(HERE / "cases.json"),
        "source_sha256":digest(source),"pointer_sha256":digest(pointer_path),
        "corpus_sha256":pointer["corpus_sha256"],"embedding_model":pointer["embedding_model"],
        "collection_sections":len(lookup),"manual_configurations":len(json.loads(source.read_text("utf-8"))),
        "query_embedding_mode":"external_openai" if args.hybrid_online else "offline_stop_before_query_embedding",
        "answer_model_calls":0,"hybrid_retrieve_calls":len(records),"lexical_evaluations":len(records),
        "lexical_entrypoints":dict(Counter(r["lexical_entrypoint"] for r in records)),
        "summary":grouped(records),
        "by_category":{g:grouped([r for r in records if r["category"] == g]) for g in sorted({r["category"] for r in records})},
        "by_cohort":{g:grouped([r for r in records if r["cohort"] == g]) for g in ("anchor_20","new_100")},
        "source_catalog":{
            sid:{"section":c["section"],"page":c["page"],"source_uri":c["source_uri"],
                 "indexed_summary_opening":c["quote"][:45]} for sid,c in lookup.items()
        },
        "records":records,
    }
    args.out.write_text(json.dumps(result,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(json.dumps(result["summary"],ensure_ascii=True))
    print(json.dumps(result["lexical_entrypoints"],ensure_ascii=True))


if __name__ == "__main__":
    main()
