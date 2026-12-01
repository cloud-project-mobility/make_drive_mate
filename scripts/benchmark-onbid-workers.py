"""Measure identical offline requests through DriveMate's actual one-shot and resident worker entry points (Linux)."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import selectors
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend/scripts"))
TIMEOUT = 60
THREAD_ENV = ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS")


def fixture(directory):
    from onbid_model import FEATURES, load_bundle, train
    from test_onbid_model import fixture_data
    data = directory / "fixture.csv"
    fixture_data().to_csv(data, index=False)
    train(data, directory / "model", n_estimators=3, n_jobs=1)
    vehicle = load_bundle(directory / "model/model_bundle.joblib")["reference_train"].iloc[10][FEATURES].to_dict()
    vehicle["engine_cc"] = None
    req = {"vehicle": vehicle, "monthly_km": 1000, "months": [0, 6, 12], "monthly_upkeep_krw": 150000}
    requests = [req, {"unrecognized": "fixture"}, req, {**req, "monthly_km": 1100},
                {**req, "vehicle": {**vehicle, "model": "미지원 합성 차명"}}]
    (directory / "requests.json").write_text(json.dumps(requests, ensure_ascii=False, allow_nan=False))


def measured_worker(args):
    import onbid_worker as worker
    original = worker.verified_bundle
    loads = []
    def timed_load(config):
        start = time.perf_counter()
        result = original(config)
        loads.append(round(1000 * (time.perf_counter() - start), 2))
        return result
    worker.verified_bundle = timed_load
    try:
        return worker.main(args)
    finally:
        Path(os.environ["BENCH_PROFILE"]).write_text(json.dumps(loads))


def read_frame(stream, timeout=TIMEOUT):
    deadline = time.monotonic() + timeout
    payload = bytearray()
    with selectors.DefaultSelector() as poll:
        poll.register(stream, selectors.EVENT_READ)
        while len(payload) < 1024 * 1024:
            if not poll.select(max(0, deadline - time.monotonic())):
                raise TimeoutError("Worker exceeded its frame deadline.")
            data = os.read(stream.fileno(), 65536)
            if not data:
                raise RuntimeError("Worker closed its pipe early.")
            payload.extend(data)
            if payload.endswith(b"\n"):
                return json.loads(payload)
    raise ValueError("Worker output exceeded benchmark limit.")


def finish(process, *, kill=False):
    if kill:
        process.kill()
    if not process.stdin.closed:
        process.stdin.close()
    deadline = time.monotonic() + TIMEOUT
    while True:
        pid, status, usage = os.wait4(process.pid, os.WNOHANG)
        if pid:
            break
        if time.monotonic() >= deadline:
            process.kill()
            _, status, usage = os.wait4(process.pid, 0)
            break
        time.sleep(0.002)
    process.returncode = os.waitstatus_to_exitcode(status)
    process.stdout.close()
    return {"exit": process.returncode, "user_cpu_ms": round(usage.ru_utime*1000, 2),
            "system_cpu_ms": round(usage.ru_stime*1000, 2), "peak_rss_kib": usage.ru_maxrss}


def start(directory, checksum, resident):
    profile = directory / (uuid.uuid4().hex + ".profile")
    command = [sys.executable, __file__, "--measured-worker", "--model-bundle", str(directory/"model/model_bundle.joblib"),
               "--model-sha256", checksum]
    if resident:
        command.append("--resident")
    child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             env={**os.environ, "BENCH_PROFILE":str(profile)}, bufsize=0)
    return child, profile


def request(process, raw, resident):
    request_id = str(uuid.uuid4())
    frame = request_id.encode()+b"\t"+raw+b"\n" if resident else raw
    process.stdin.write(frame)
    if not resident:
        process.stdin.close()
    answer = read_frame(process.stdout)
    if resident:
        if answer.get("id") != request_id or set(answer) != {"id", "exit", "body"}:
            raise RuntimeError("Unexpected correlation frame.")
        return answer["body"], answer["exit"]
    return answer, None


def run_mode(directory, checksum, raws, resident):
    process, profile = None, None
    replies, samples, processes, loads = [], [], [], []
    beginning = time.perf_counter()
    try:
        for order, raw in enumerate(raws):
            before = time.perf_counter()
            if process is None:
                process, profile = start(directory, checksum, resident)
            answer, code = request(process, raw, resident)
            if not resident:
                usage = finish(process)
                process = None
                code = usage["exit"]
                processes.append(usage)
                loads.extend(json.loads(profile.read_bytes()))
            elapsed = round((time.perf_counter() - before)*1000, 2)
            expected_code = 2 if order == 1 else 0
            if code != expected_code or answer["ok"] != (expected_code == 0):
                raise RuntimeError("Unexpected synthetic result.")
            replies.append(answer)
            outcome = answer["evidence"]["status"] if answer["ok"] else answer["error"]["code"]
            samples.append({"case": ["supported", "invalid", "repeat", "changed", "unsupported"][order],
                            "outcome": outcome, "elapsed_ms": elapsed})
        if process is not None:
            usage = finish(process)
            process = None
            if usage["exit"] != 0:
                raise RuntimeError("Unclean resident shutdown.")
            processes.append(usage)
            loads.extend(json.loads(profile.read_bytes()))
    finally:
        if process is not None:
            finish(process, kill=True)
    report = {"process_count": len(processes), "successful_model_loads": len(loads), "load_ms": loads,
              "wall_ms": round((time.perf_counter()-beginning)*1000, 2), "requests": samples,
              "total_worker_cpu_ms": round(sum(p["user_cpu_ms"]+p["system_cpu_ms"] for p in processes),2),
              "max_worker_peak_rss_kib": max(p["peak_rss_kib"] for p in processes)}
    return replies, report


def timeout_recovery(directory, checksum, raw, expected):
    process, _ = start(directory, checksum, True)
    try:
        os.kill(process.pid, signal.SIGSTOP)
        os.waitpid(process.pid, os.WUNTRACED)
        process.stdin.write(str(uuid.uuid4()).encode()+b"\t"+raw+b"\n")
        try:
            read_frame(process.stdout, timeout=0.1)
        except TimeoutError:
            pass
        else:
            raise RuntimeError("Expected an injected timeout.")
    finally:
        finish(process, kill=True)
    replacement, _ = start(directory, checksum, True)
    try:
        answer, code = request(replacement, raw, True)
        if answer != expected or code != 0:
            raise RuntimeError("Replacement worker did not reproduce the verified answer.")
    finally:
        finish(replacement)
    return "stopped_fixture_worker_timed_out_reaped_new_pid_and_request_id_verified"


def cgroup_limits():
    location = next((s[3:] for s in Path("/proc/self/cgroup").read_text().splitlines() if s.startswith("0::")), None)
    root = Path("/sys/fs/cgroup")
    if not location or not (root/location.lstrip("/")).is_dir():
        return {"version": None, "cpu_quota_cores": None, "memory_limit_bytes": None}
    current = root/location.lstrip("/")
    quotas, memory = [], []
    while current == root or root in current.parents:
        if (current/"cpu.max").is_file():
            quota, window = (current/"cpu.max").read_text().split()
            if quota != "max": quotas.append(int(quota)/int(window))
        if (current/"memory.max").is_file():
            size = (current/"memory.max").read_text().strip()
            if size != "max": memory.append(int(size))
        current = current.parent
    return {"version": 2, "cpu_quota_cores": min(quotas, default=None), "memory_limit_bytes": min(memory, default=None)}


def main():
    if len(sys.argv)>1 and sys.argv[1] == "--measured-worker":
        return measured_worker(sys.argv[2:])
    if len(sys.argv)==3 and sys.argv[1] == "--create-fixture":
        fixture(Path(sys.argv[2]))
        return 0
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    options = parser.parse_args()
    for name in THREAD_ENV:
        os.environ[name] = "1"
    for name in tuple(os.environ):
        if name.startswith(("OPENAI_", "AWS_", "DRIVEMATE_", "ONBID_")):
            del os.environ[name]
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        subprocess.run([sys.executable, __file__, "--create-fixture", tmp], check=True, timeout=180, stdout=subprocess.DEVNULL)
        bundle = directory/"model/model_bundle.joblib"
        with bundle.open("rb") as stream:
            checksum = hashlib.file_digest(stream, "sha256").hexdigest()
        raws = [json.dumps(item, ensure_ascii=False, separators=(",", ":")).encode()
                for item in json.loads((directory/"requests.json").read_bytes())]
        one, one_stats = run_mode(directory, checksum, raws, False)
        warm, warm_stats = run_mode(directory, checksum, raws, True)
        if one != warm or one[0] != one[2] or one[4]["evidence"]["status"] != "deferred":
            raise RuntimeError("Offline response parity check failed.")
        result = {"kind": "local_synthetic_worker_comparison", "captured_at": datetime.now(ZoneInfo("Asia/Seoul")).isoformat(),
                  "python": sys.version.split()[0], "dataset_sha256": hashlib.sha256((directory/"fixture.csv").read_bytes()).hexdigest(),
                  "model_sha256": checksum, "model_bytes": bundle.stat().st_size, "threads":1, "nice":os.nice(0),
                  "limits":cgroup_limits(), "one_shot":one_stats, "resident":warm_stats, "all_responses_identical":True,
                  "resident_timeout_recovery":timeout_recovery(directory, checksum, raws[0], one[0])}
    output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if options.output:
        options.output.write_text(output)
    else:
        print(output, end="")
    return 0


if __name__ == "__main__":
    sys.exit(main())
