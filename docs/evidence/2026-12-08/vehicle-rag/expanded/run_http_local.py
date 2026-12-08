"""Exercise a disposable Spring instance over loopback, using one regular account."""
import argparse
import hashlib
import json
import os
from collections import Counter
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener, ProxyHandler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--jar", type=Path, required=True)
    parser.add_argument("--java", default=shutil.which("java") or "java", help="actual JDK java executable")
    parser.add_argument("--cases", type=Path, default=Path(__file__).with_name("cases.json"))
    parser.add_argument("--out", type=Path, default=Path(__file__).with_name("http_local.json"))
    parser.add_argument("--focus", help="Optional single case ID for an isolated diagnostic")
    args = parser.parse_args()
    repo = args.repo.resolve()
    fixture = json.loads(args.cases.read_text(encoding="utf8"))
    ids = [c[0] for c in fixture["cases"]]
    if len(ids) != len(set(ids)) or len(ids) < 120:
        raise ValueError("Expected 120 or more distinct cases")
    if args.focus:
        if args.focus not in ids:
            raise ValueError("Unknown case ID")
        fixture["cases"]=[case for case in fixture["cases"] if case[0]==args.focus]
        ids=[args.focus]
    pointer = repo / "assets/vehicle-manuals/local_collection.json"
    with socket.socket() as port_probe:
        port_probe.bind(("127.0.0.1", 0))
        port = port_probe.getsockname()[1]
    # Allowlist process variables. No .env, OpenAI, remote database, telemetry or session credentials.
    inherited = {"PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG", "LOCALAPPDATA", "USERPROFILE"}
    env = {k:v for k,v in os.environ.items() if k.upper() in inherited}
    env.update({
        "DRIVEMATE_ALLOW_LLM":"true", "DRIVEMATE_VEHICLE_RAG_ENABLED":"true",
        "DRIVEMATE_PYTHON":sys.executable, "DRIVEMATE_ML_WORKER":str(repo/"backend/scripts/onbid_worker.py"),
        "DRIVEMATE_VEHICLE_RAG_COLLECTION":str(pointer),
        "DRIVEMATE_VEHICLE_RAG_COLLECTION_SHA256":hashlib.sha256(pointer.read_bytes()).hexdigest(),
        "DRIVEMATE_VEHICLE_RAG_BACKEND":"local", "DRIVEMATE_LLM_DAILY_LIMIT":str(len(ids)+10),
        "SERVER_ADDRESS":"127.0.0.1", "SERVER_PORT":str(port),
        "SPRING_DATASOURCE_URL":"jdbc:h2:mem:dmaudit;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH;DB_CLOSE_DELAY=-1",
    })
    opener = build_opener(ProxyHandler({}))
    def http(route, body=None, token=None):
        headers={"Content-Type":"application/json; charset=utf-8"}
        if token:
            headers["Authorization"]="Bearer "+token
        req=Request(f"http://127.0.0.1:{port}/api/v1/"+route,
                    data=json.dumps(body,ensure_ascii=False).encode() if body is not None else None, headers=headers)
        try:
            res=opener.open(req,timeout=130)
        except HTTPError as err:
            res=err
        with res:
            return res.status,json.load(res)

    rows=[]
    report={"scope":"local real TCP HTTP, unmodified Spring controller + Python worker, no paid provider key",
            "cases_sha256":hashlib.sha256(args.cases.read_bytes()).hexdigest(),
            "jar_sha256":hashlib.sha256(args.jar.read_bytes()).hexdigest(),
            "collection_pointer_sha256":env["DRIVEMATE_VEHICLE_RAG_COLLECTION_SHA256"],
            "database":"disposable H2 PostgreSQL mode","accounts":1,
            "server_rate_limit":"12/user/60s; each batch is separated by 61s from the previous batch's first request",
            "isolated_daily_budget":len(ids)+10,"provider_key_supplied":False,
            "method":"POST","endpoint":"/api/v1/assistant/query",
            "provider_calls_note":"zero inferred from credential-free process and worker control flow; no network packet capture",
            "rows":rows}
    def persist():
        report["http_counts"]=dict(Counter(str(r["status"]) for r in rows))
        report["error_counts"]=dict(Counter(r["error"] for r in rows if r["error"]))
        report["complete"]=(len(rows)==len(ids))
        tmp=args.out.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
        tmp.replace(args.out)

    with tempfile.TemporaryDirectory() as scratch:
        process=subprocess.Popen([args.java,"-Xmx384m","-jar",str(args.jar.resolve())],
                    cwd=scratch,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        def observe_startup():
            for line in process.stdout:
                for marker in (b"Tomcat initialized", b"Tomcat started", b"Started DriveMate", b"APPLICATION FAILED TO START", b"Caused by: "):
                    if marker in line:
                        print("Spring startup:",marker.decode(),flush=True)
        threading.Thread(target=observe_startup,daemon=True).start()
        print("Starting disposable local Spring server on loopback port",port,flush=True)
        try:
            for _ in range(180):
                if process.poll() is not None:
                    raise RuntimeError("Spring exited before health check")
                try:
                    if http("health")[0]==200: break
                except (URLError,TimeoutError,ConnectionError): pass
                time.sleep(.5)
            else: raise RuntimeError("Spring health timed out")
            print("Spring /health passed",flush=True)
            account={"email":"qa-"+secrets.token_hex(6)+"@example.test","password":secrets.token_urlsafe(18)}
            if http("auth/register",account)[0]!=201: raise RuntimeError("Local registration failed")
            status,login=http("auth/login",account)
            if status!=200: raise RuntimeError("Local login failed")
            token=login["access_token"]
            report["authenticated"]=http("auth/me",token=token)[0]==200
            if not report["authenticated"]: raise RuntimeError("Local session invalid")
            print("Regular account registered, logged in and verified",flush=True)
            batch_begin=0
            for i,(case,car,question,gold,_,category) in enumerate(fixture["cases"]):
                if i%12==0:
                    if i: time.sleep(max(0,61+batch_begin-time.monotonic()))
                    batch_begin=time.monotonic()
                make,model,year,fuel=fixture["identities"][car]
                body={"question":question,"vehicle_identity":dict(make=make,model=model,model_year=year,fuel=fuel),
                      "context":{"demo":False,"vehicle":None,"maintenance":[],"next_plan":None}}
                begin=time.monotonic()
                status,data=http("assistant/query",body,token)
                error=data.get("error",{}).get("code")
                rag=data.get("vehicle_rag",{})
                flow={"llm_not_configured":"worker stops before retrieval and answer when selector lacks credential",
                      "invalid_request":"request rejected; no retrieved result",
                      "rate_limited":"quota/rate limit rejected request"}.get(error,
                      "response returned" if not error else "application error; inspect code")
                rows.append({"id":case,"identity":car,"question":question,"category":category,
                         "status":status,"error":error,"flow":flow,"duration_ms":round((time.monotonic()-begin)*1000),
                         "answer":data.get("answer"),"answer_status":data.get("status"),"rag_status":rag.get("status"),
                         "source_ids":[s.get("source_id") for s in rag.get("sources",[])],
                         "selected_source_ids":rag.get("answer_source_ids",[]),"provider":data.get("provider"),
                         "model_called":False if error=="llm_not_configured" or data.get("provider",{}).get("status")=="not_called" else None})
                persist()
                if (i+1)%12==0: print(i+1,report["http_counts"],report["error_counts"],flush=True)
        finally:
            process.terminate()
            try: process.wait(timeout=12)
            except subprocess.TimeoutExpired:
                process.kill();process.wait()

if __name__=="__main__":
    main()
