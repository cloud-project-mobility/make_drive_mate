"""Evaluate the real DriveMate consultation worker on the fixed synthetic questions.

Use --check for an offline input check or --live for real OpenAI calls.
Outputs contain synthetic questions, answers, citations, statuses and token counts.
"""
import argparse
from collections import Counter
from contextlib import redirect_stdout
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from unittest.mock import patch

FIXTURE_HASH = "902ac534aff720a2f71900e345b364eaf040c152be09fe47af6ec2fde7b0fbd2"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def make_request(row, identities):
    # No gold labels, expected source IDs, scores or answer hints are used here.
    _, vehicle_key, question, *_ = row
    make, model, year, fuel = identities[vehicle_key]
    identity = {"make":make, "model":model, "model_year":year, "fuel":fuel}
    # Match the existing 120-question local HTTP evaluation. Only the
    # synthetic registered identity and question vary. Do not invent mileage.
    return {"question":question, "vehicle_identity":identity, "context":{
        "demo":False, "vehicle":None, "maintenance":[], "next_plan":None}}


def run_worker(worker, documents, args, request):
    observed = {"generation_attempts":0,"embedding_attempts":0,
                "retrieval_status":"not_called","retrieved_source_ids":[]}
    adapter = []
    production_selector = worker.openai_selector
    production_embed = documents.embed
    production_retrieval = worker.retrieve_for_assistant

    def track_selector(*selector_args, **selector_kwargs):
        selector = production_selector(*selector_args, **selector_kwargs)
        adapter.append(selector)
        def generate(prompt):
            observed["generation_attempts"] += 1
            try:
                return selector(prompt)
            finally:
                generate.last_call = selector.last_call
        return generate

    def track_embed(*embed_args, **embed_kwargs):
        observed["embedding_attempts"] += 1
        return production_embed(*embed_args, **embed_kwargs)

    def track_retrieval(*retrieval_args, **retrieval_kwargs):
        result = production_retrieval(*retrieval_args, **retrieval_kwargs)
        observed["retrieval_status"] = result["status"]
        observed["retrieved_source_ids"] = [s["source_id"] for s in result["sources"]]
        observed["embedding_usage"] = dict(retrieval_kwargs.get("usage") or {})
        return result

    input_stream = io.TextIOWrapper(io.BytesIO(json.dumps(request,ensure_ascii=False).encode("utf-8")),encoding="utf-8")
    output = io.StringIO()
    start = time.monotonic()
    # Wrappers count and observe the original calls. They pass through every
    # real prompt, vector, response and exception without altering the return.
    with (patch.object(worker,"openai_selector",track_selector),
          patch.object(worker,"retrieve_for_assistant",track_retrieval),
          patch.object(documents,"embed",track_embed),
          patch.object(sys,"stdin",input_stream), redirect_stdout(output)):
        exit_code = worker.main(args)
    result = json.loads(output.getvalue())
    provider = dict(result.get("provider") or {})
    if adapter:
        provider.update(worker._safe_llm_metadata(adapter[0].last_call))
    observed.update({
        "elapsed_seconds":round(time.monotonic()-start,3),
        "worker_exit_code":exit_code, "worker_error":result.get("error",{}).get("code"),
        "answer_status":result.get("status"),"answer":result.get("answer"),
        "used_retrieval_status":result.get("vehicle_rag",{}).get("status"),
        "cited_source_ids":result.get("vehicle_rag",{}).get("answer_source_ids",[]),
        "provider":provider,
    })
    return observed


def summarize(records):
    positive = [r for r in records if r["expected"]]
    negative = [r for r in records if not r["expected"]]
    # Exact citation set coverage and abstention are measurable without an LLM
    # judge. A citation hit does not attest to semantic correctness.
    return {
        "attempted":len(records),
        "worker_successes":sum(r["worker_exit_code"] == 0 for r in records),
        "generation_attempts":sum(r["generation_attempts"] for r in records),
        "confirmed_completed_generations":sum(r["provider"].get("status") == "completed" for r in records),
        "embedding_attempts":sum(r["embedding_attempts"] for r in records),
        "provider_status_counts":dict(Counter(r["provider"].get("status","unknown") for r in records)),
        "answer_status_counts":dict(Counter(r["answer_status"] or "worker_error" for r in records)),
        "generation_tokens_measured":{k:sum(r["provider"].get("usage",{}).get(k,0) for r in records)
            for k in ("input_tokens","output_tokens","total_tokens")},
        "generation_attempts_with_unreported_tokens":sum(bool(r["generation_attempts"]) and
            "total_tokens" not in r["provider"].get("usage",{}) for r in records),
        "embedding_tokens_measured":sum((r.get("embedding_usage") or {}).get("embedding_input_tokens") or 0 for r in records),
        "embedding_attempts_with_unreported_tokens":sum(bool(r["embedding_attempts"]) and
            (r.get("embedding_usage") or {}).get("embedding_input_tokens") is None for r in records),
        "supported_denominator":len(positive),
        "supported_all_expected_retrieved":sum(set(r["expected"]) <= set(r["retrieved_source_ids"]) for r in positive),
        "supported_answered_with_all_expected_cited":sum(r["answer_status"] == "answered" and
            set(r["expected"]) <= set(r["cited_source_ids"]) for r in positive),
        "unsupported_denominator":len(negative),
        "unsupported_abstained_status":sum(r["answer_status"] == "abstained" for r in negative),
        "unsupported_answered_status_needs_review":sum(r["answer_status"] == "answered" for r in negative),
    }


def save(path, report):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    tmp.replace(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo",type=Path,required=True)
    parser.add_argument("--cases",type=Path,required=True)
    parser.add_argument("--out",type=Path,required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check",action="store_true")
    mode.add_argument("--live",action="store_true")
    args = parser.parse_args()
    repo = args.repo.resolve()
    sys.path.insert(0,str(repo/"backend/scripts"))
    import assistant_worker as worker
    import document_rag as documents
    import vehicle_rag as vehicle

    if digest(args.cases) != FIXTURE_HASH:
        parser.error("Question fixture differs from the frozen 120-question evaluation.")
    cases = json.loads(args.cases.read_text("utf-8"))
    rows = cases["cases"]
    assert len(rows) == len({r[2] for r in rows}) == len({r[0] for r in rows}) == 120
    pointer = repo/"assets/vehicle-manuals/local_collection.json"
    pointer_sha = digest(pointer)
    config = vehicle.load_pointer(pointer,pointer_sha)
    index, _ = vehicle.read_json(pointer.parent/config["index_relative_path"], vehicle.MAX_INDEX_BYTES)
    vehicle.validate_public_index(index)
    assert config["corpus_sha256"] == index["corpus_sha256"] == vehicle.reviewed_corpus(repo/"docs/vehicle-manuals.json")["corpus_sha256"]
    requests = [make_request(row,cases["identities"]) for row in rows]
    for req in requests:
        worker.parse_request(json.dumps(req).encode("utf-8"))
    if args.check:
        print("Validated 120 synthetic worker requests and the bundled manual index. No network calls.")
        return 0
    if not os.environ.get("OPENAI_API_KEY","").strip():
        parser.error("The OpenAI credential is unavailable.")
    if args.out.exists():
        parser.error("Result path already exists. Choose a fresh path to avoid duplicate runs.")
    args.out.parent.mkdir(parents=True,exist_ok=True)
    report = {"started_utc":datetime.now(timezone.utc).isoformat(),
              "git_commit":subprocess.check_output(["git","-C",str(repo),"rev-parse","HEAD"],text=True).strip(),
              "fixture_sha256":FIXTURE_HASH,"corpus_sha256":config["corpus_sha256"],
              "run_status":"running","requested_cases":len(rows),"records":[]}
    worker_args = ["--allow-llm","--vehicle-rag-enabled","--vehicle-rag-backend","local",
                   "--vehicle-collection",str(pointer),"--vehicle-collection-sha256",pointer_sha]
    save(args.out,report)
    for row,req in zip(rows,requests,strict=True):
        case_id, car, question, gold, _, category = row
        observation = run_worker(worker,documents,worker_args,req)
        rec = {"id":case_id,"vehicle":car,"question":question,"category":category,
               "expected":gold if isinstance(gold,list) else [gold] if gold else [],**observation}
        report["records"].append(rec)
        report["summary"] = summarize(report["records"])
        # Stop deterministic authorization, quota and model-access errors without
        # repeating 119 billable or futile attempts. Never print response bodies.
        provider = rec["provider"]
        stop = (rec["worker_error"] == "LLM_NOT_CONFIGURED" or provider.get("http_status") in (401,403,404) or
                provider.get("error_code") in ("insufficient_quota","invalid_api_key","model_not_found"))
        if len(report["records"]) == 1 and rec["generation_attempts"] and provider.get("status") != "completed":
            stop = True
        if len(report["records"]) >= 3:
            consecutive_failures = all(r["worker_exit_code"] != 0 for r in report["records"][-3:])
            stop = stop or consecutive_failures
        if stop:
            report["run_status"] = "stopped_provider_error"
        save(args.out,report)
        print(case_id, rec["answer_status"] or "worker_error", provider.get("status","unknown"),flush=True)
        if stop:
            return 2
    report["by_category"] = {key:summarize([r for r in report["records"] if r["category"] == key])
                             for key in sorted({row[5] for row in rows})}
    report["finished_utc"] = datetime.now(timezone.utc).isoformat()
    report["run_status"] = "complete" if report["summary"]["worker_successes"] == len(rows) else "complete_with_errors"
    save(args.out,report)
    return 0 if report["run_status"] == "complete" else 1


if __name__ == "__main__":
    raise SystemExit(main())
