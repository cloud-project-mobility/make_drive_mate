"""Compare two DriveMate Spring jars over HTTP using isolated H2 and timed worker fixtures."""
import argparse
import concurrent.futures
import hashlib
import http.client
import json
import math
import os
import platform
import socket
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path


PRICE = ("valuation/simulations", {"vehicle": {"model": "Avante", "age_years": 10, "odometer_km": 100000}})
KNOWLEDGE = ("knowledge/query", {"question": "DriveMate documents"})
ASSISTANT = ("assistant/query", {"question": "Vehicle maintenance", "context": {
    "demo": False, "vehicle": None, "maintenance": [], "next_plan": None}})
WORKER = '''
import json, sys, time
from pathlib import Path
name = Path(__file__).stem
events = Path(__file__).with_name("events.jsonl")
def mark(event):
    with events.open("a") as out:
        print(json.dumps([name, event, time.monotonic_ns()]), file=out)
def work():
    mark("start")
    time.sleep(0.25)
    mark("end")
    if name == "onbid_worker":
        return dict(ok=True, api_version="onbid-worker-v1", evidence={}, explanation={})
    if name == "assistant_worker":
        return dict(ok=True, api_version="assistant-v1", answer="fixture", facts=[], price_generation_by_llm=False,
                    vehicle_rag=dict(scope="public_vehicle", status="disabled", method=None, sources=[], answer_source_ids=[]))
    return dict(ok=True, api_version="document-rag-v1",
                result=dict(status="retrieval_only", sources=[], answer_source_ids=[]))
if "--resident" in sys.argv:
    for line in sys.stdin:
        key, payload = line.split("\\t", 1)
        json.loads(payload)
        print(json.dumps(dict(id=key, exit=0, body=work())), flush=True)
else:
    json.load(sys.stdin)
    print(json.dumps(work()))
'''


def request(port, path, account=0, body=None):
    headers = {"Authorization": f"Bearer benchmark-{account}", "Content-Type": "application/json"}
    client = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    start = time.monotonic_ns()
    try:
        client.request("GET" if body is None else "POST", "/api/v1/" + path,
                       json.dumps(body) if body is not None else None, headers)
        response = client.getresponse()
        data = json.loads(response.read())
        if response.status not in (200, 429):
            raise RuntimeError(f"{path}: {response.status} {data}")
        return response.status, (time.monotonic_ns() - start) / 1e6
    finally:
        client.close()


def summarize(samples):
    ok = sorted(ms for status, ms in samples if status == 200)
    def percentile(p):
        return round(ok[math.ceil(p * len(ok)) - 1], 2) if ok else None
    return dict(http_status=dict(sorted(Counter(status for status, ms in samples).items())),
                success_p50_ms=percentile(.50), success_p95_ms=percentile(.95))


def seed(folder, rounds):
    rows = []
    for i in range(rounds):
        email = f"bench{i}@example.invalid"
        digest = hashlib.sha256(f"benchmark-{i}".encode()).hexdigest()
        rows += [f"INSERT INTO accounts VALUES ('u{i}','{email}','x','x','2026-01-01');",
                 f"INSERT INTO google_identities(subject,user_id,email) VALUES ('sub{i}','u{i}','{email}');",
                 f"INSERT INTO sessions VALUES ('{digest}','u{i}',4102444800000,'google');"]
    (folder / "seed.sql").write_text("\n".join(rows))
    for worker in ("onbid_worker", "assistant_worker", "document_rag"):
        (folder / f"{worker}.py").write_text(WORKER)
    (folder / "events.jsonl").touch()


def burst(port, account, calls):
    gate = threading.Barrier(len(calls))
    def send(call):
        gate.wait(timeout=5)
        return request(port, call[0], account, call[1])
    with concurrent.futures.ThreadPoolExecutor(len(calls)) as pool:
        return list(pool.map(send, calls))


def measurements(port, folder, rounds):
    for _ in range(20):
        request(port, "auth/me")
    result = {"google_profile": summarize([request(port, "auth/me") for _ in range(120)])}
    for name, calls in [("duplicate_price", [PRICE] * 4), ("duplicate_knowledge", [KNOWLEDGE] * 2),
                        ("mixed", [PRICE, KNOWLEDGE, ASSISTANT])]:
        events = folder / "events.jsonl"
        offset = events.stat().st_size
        samples = []
        overlaps = 0
        for account in range(rounds):
            start = events.stat().st_size
            samples.extend(burst(port, account, calls))
            with events.open() as stream:
                stream.seek(start)
                intervals = [json.loads(line) for line in stream]
            if name == "mixed" and len(intervals) == 6:
                starts = [t for _, phase, t in intervals if phase == "start"]
                ends = [t for _, phase, t in intervals if phase == "end"]
                overlaps += max(starts) < min(ends)
        with events.open() as stream:
            stream.seek(offset)
            counts = Counter(worker for worker, phase, _ in map(json.loads, stream) if phase == "start")
        result[name] = dict(**summarize(samples), worker_calls=dict(sorted(counts.items())))
        if name == "mixed":
            result[name]["rounds_all_three_overlapped"] = overlaps
    return result


def measure(jar, rounds):
    jar = jar.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="drivemate-bench-") as tmp:
        folder = Path(tmp)
        seed(folder, rounds)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        env = dict(PATH=os.environ["PATH"], HOME=tmp, SERVER_PORT=str(port),
                   SPRING_DATASOURCE_URL="jdbc:h2:mem:bench;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE",
                   SPRING_SQL_INIT_DATA_LOCATIONS=(folder / "seed.sql").as_uri(),
                   DRIVEMATE_PYTHON=sys.executable, DRIVEMATE_ML_WORKER=str(folder / "onbid_worker.py"),
                   DRIVEMATE_RAG_WORKER=str(folder / "document_rag.py"), DRIVEMATE_RAG_COLLECTION="fixture",
                   DRIVEMATE_MODEL_BUNDLE="fixture", DRIVEMATE_ALLOW_LLM="true", DRIVEMATE_LLM_DAILY_LIMIT="1000",
                   DRIVEMATE_KNOWLEDGE_ALLOWED_EMAILS=",".join(f"bench{i}@example.invalid" for i in range(rounds)))
        with (folder / "spring.log").open("w+") as log:
            server = subprocess.Popen(["java", "-Xmx384m", "-jar", str(jar)], env=env, cwd=tmp, stdout=log,
                                      stderr=subprocess.STDOUT)
            try:
                for _ in range(300):
                    if server.poll() is not None:
                        log.seek(0)
                        raise RuntimeError(log.read()[-4000:])
                    try:
                        request(port, "health")
                        break
                    except OSError:
                        time.sleep(.2)
                else:
                    raise RuntimeError("Spring did not start")
                result = measurements(port, folder, rounds)
            finally:
                server.terminate()
                try:
                    server.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    server.kill()
                    server.wait()
        with zipfile.ZipFile(jar) as bundle:
            result["h2"] = next(n.split("/")[-1] for n in bundle.namelist() if n.startswith("BOOT-INF/lib/h2-"))
        with jar.open("rb") as source:
            result["jar_sha256"] = hashlib.file_digest(source, "sha256").hexdigest()
        return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--rounds", type=int, choices=range(1, 31), default=8)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    report = dict(started_utc=datetime.now(timezone.utc).isoformat(), rounds=args.rounds, worker_delay_ms=250,
                  python=platform.python_version(), java=subprocess.check_output(["java", "-version"],
                  stderr=subprocess.STDOUT, text=True).splitlines()[0])
    for label in ("before", "after"):
        report[label] = measure(getattr(args, label), args.rounds)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))
