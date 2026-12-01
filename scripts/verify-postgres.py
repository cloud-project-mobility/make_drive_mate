"""Run isolated PostgreSQL + pgvector + Spring integration with synthetic inputs and no provider calls.

Requires Java 17, built Spring JAR, matching local pg_ctl/initdb with pgvector installed,
OpenSSL and the pinned Python ML/RAG dependencies. Creates only a new temporary cluster.
"""
import concurrent.futures
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from unittest.mock import patch

import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend/scripts"))
import document_rag as rag
from onbid_model import FEATURES, train, load_bundle
from test_onbid_model import fixture_data


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def check(value, message):
    if not value:
        raise RuntimeError(message)


def run(*args, **kwargs):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, **kwargs)


@contextmanager
def local_cluster(root):
    pg = root / "pg"
    run("initdb", "-D", pg, "-U", "fixture_owner", "--auth-local=trust", "--auth-host=scram-sha-256",
        "--no-locale", "--encoding=UTF8", "--no-instructions")
    key, cert = pg / "server.key", pg / "server.crt"
    run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-keyout", key, "-out", cert, "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
        stderr=subprocess.DEVNULL)
    key.chmod(0o600)
    port = free_port()
    with (pg / "postgresql.conf").open("a") as config:
        config.write(f"\nport={port}\nlisten_addresses='127.0.0.1'\nssl=on\nunix_socket_directories='{root}'\nshared_buffers='24MB'\n")
    run("pg_ctl", "-D", pg, "-l", root / "postgres.log", "-w", "start")
    try:
        password = secrets.token_hex(24)
        with psycopg.connect(dbname="postgres", user="fixture_owner", host=str(root), port=port, autocommit=True) as conn:
            conn.execute(sql.SQL("CREATE ROLE fixture_app LOGIN PASSWORD {}").format(sql.Literal(password)))
            conn.execute("CREATE EXTENSION vector")
            conn.execute("CREATE SCHEMA drivemate_rag AUTHORIZATION fixture_app")
            conn.execute("GRANT CREATE,USAGE ON SCHEMA public TO fixture_app")
            versions = conn.execute("SELECT current_setting('server_version'), extversion FROM pg_extension WHERE extname='vector'").fetchone()
        yield {"HOST": "127.0.0.1", "PORT": str(port), "DATABASE": "postgres", "USER": "fixture_app",
               "PASSWORD": password, "SSLROOTCERT": str(cert)}, versions
    finally:
        run("pg_ctl", "-D", pg, "-m", "fast", "-w", "stop")


def verify_rag(pg):
    doc = dict(document_id="fixture", title="합성 검색 문서", provenance="fixture", status="plan", source_uri="fixture:example")
    chunks = rag.chunk_document(doc, [{"location": "1절", "text": "합성 자료입니다. 공매 가격의 근거와 판단 유보를 설명하는 테스트 문장입니다."}])
    corpus = {"documents": [doc], "chunks": chunks}
    signature = rag.digest(rag.canonical(corpus).encode())
    vec = [1.] + [0.] * (rag.DIMENSIONS - 1)
    index = dict(corpus, collection_id="rag-" + signature[:20], corpus_sha256=signature, embedding_model=rag.EMBEDDING_MODEL,
                 dimensions=rag.DIMENSIONS, vectors=[vec])
    rag.validate_index(index)
    with patch.dict(os.environ, {"DRIVEMATE_PG_" + k: v for k, v in pg.items()}):
        rag.store_pgvector(index)
        rag.store_pgvector(index)
        rows, detail = rag.retrieve("공매 가격의 근거", index, vec, backend="pgvector")
        check(rows[0]["source_id"] == chunks[0]["source_id"] and detail["evidence_gate_passed"], "pgvector source mismatch")


def verify_app(root, pg):
    jar = ROOT / "backend-spring/target/drivemate-api-0.2.0.jar"
    check(jar.is_file(), "Build the Spring JAR first.")
    csv = root / "synthetic.csv"
    fixture_data().to_csv(csv, index=False)
    train(csv, root / "synthetic-model", n_estimators=3, n_jobs=1)
    path = root / "synthetic-model/model_bundle.joblib"
    row = load_bundle(path)["reference_train"].iloc[10][FEATURES].to_dict()
    # pandas NaN is not a valid API value.
    row["engine_cc"] = None
    request = dict(vehicle=row, months=[0, 6, 12], monthly_km=700, monthly_upkeep_krw=50000, use_llm=False)
    port = free_port()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("DRIVEMATE_", "OPENAI_", "SERVER_", "SPRING_", "KAKAO_", "GOOGLE_", "HYUNDAI_"))}
    env.pop("DEBUG", None)
    env.update(SERVER_PORT=str(port), SERVER_ADDRESS="127.0.0.1", DRIVEMATE_PROVIDER_MODE="mock",
               SPRING_DATASOURCE_USERNAME=pg["USER"], SPRING_DATASOURCE_PASSWORD=pg["PASSWORD"],
               SPRING_DATASOURCE_URL=f"jdbc:postgresql://127.0.0.1:{pg['PORT']}/postgres?sslmode=verify-full&sslrootcert={pg['SSLROOTCERT']}",
               DRIVEMATE_MODEL_SHA256=hashlib.sha256(path.read_bytes()).hexdigest(), DRIVEMATE_MODEL_BUNDLE=str(path),
               DRIVEMATE_PYTHON=sys.executable, DRIVEMATE_ML_WORKER=str(ROOT/"backend/scripts/onbid_worker.py"))

    def http(route, method="GET", data=None, token=None):
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/v1/" + route, method=method, headers=headers,
                                     data=None if data is None else json.dumps(data, allow_nan=False).encode())
        try:
            with urllib.request.urlopen(req, timeout=125) as r:
                return r.status, json.load(r)
        except urllib.error.HTTPError as error:
            return error.code, json.load(error)

    @contextmanager
    def api():
        with (root / "spring.log").open("ab") as log:
            proc = subprocess.Popen(["java", "-Xmx192m", "-XX:ActiveProcessorCount=2", "-jar", str(jar)], cwd=root,
                                    env=env, stdout=log, stderr=subprocess.STDOUT)
            try:
                for _ in range(240):
                    if proc.poll() is not None:
                        raise RuntimeError("Spring startup failed")
                    try:
                        if http("health")[0] == 200:
                            break
                    except OSError:
                        pass
                    time.sleep(.5)
                else:
                    raise RuntimeError("Spring readiness timed out")
                yield
            finally:
                proc.terminate()
                proc.wait(timeout=50)

    credentials = dict(email="driver@example.test", password=secrets.token_hex(18))
    with api():
        first = http("auth/register", "POST", credentials)[1]["access_token"]
        other = http("auth/register", "POST", {**credentials, "email": "second@example.test"})[1]["access_token"]

        def save(i):
            ident = f"fixture-{i}"
            return http("vehicles/" + ident, "PUT", {"id": ident, "name": "합성 차량", "model": "아반떼", "powertrain": "ICE",
                        "odometerKm": 40000, "createdAt": datetime.now(timezone.utc).isoformat()}, first)[0]
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            codes = sorted(pool.map(save, range(4)))
        check(codes == [200, 200, 200, 409], "Concurrent vehicle limit failed")
        check(http("vehicles", token=other)[1]["vehicles"] == [], "Account isolation failed")
        check(http("knowledge/query", "POST", {"question": "합성 문서"}, other)[0] == 403, "RAG allowlist failed")
        durations = []
        for _ in range(3):
            started = time.monotonic()
            status, body = http("valuation/simulations", "POST", request, first)
            durations.append(round((time.monotonic() - started)*1000, 1))
            check(status == 200 and body["evidence"]["status"] != "deferred", "Synthetic supported valuation failed")
            check([r["months"] for r in body["evidence"]["scenarios"]] == [0, 6, 12], "Missing horizons")
        status, unsupported = http("valuation/simulations", "POST", {**request, "vehicle": {**row, "make": "페라리", "model": "F8"}}, first)
        check(status == 200 and unsupported["evidence"]["status"] == "deferred", "Expected abstention")
    with api():
        token = http("auth/login", "POST", credentials)[1]["access_token"]
        check(len(http("vehicles", token=token)[1]["vehicles"]) == 3, "Vehicle persistence failed")
        check(http("auth/logout", "POST", token=token)[0] == 200 and http("vehicles", token=token)[0] == 401, "Session revocation failed")
    return {"parallel_vehicle_put": codes, "synthetic_valuation_ms_cold_then_warm": durations,
            "tested_months": [0, 6, 12], "vehicles_after_restart": 3, "foreign_brand": "deferred", "rag_unlisted_http": 403}


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="drivepg-") as tmp:
        root = Path(tmp)
        with local_cluster(root) as (pg, versions):
            verify_rag(pg)
            result = verify_app(root, pg)
            print(json.dumps({"postgres": versions[0], "pgvector": versions[1], "tls": "verify-full",
                              "data": "synthetic", "pgvector_store_reimport_retrieve": "passed", **result}, indent=2))
