"""Start isolated loopback app services. GPT calls occur only from explicit app UI actions."""
import json
import os
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / "backend/scripts"))
from onbid_explain import load_openai_config

def main():
    env_file = Path(sys.argv[1])
    config = load_openai_config(env_file)
    folder = root / ".runtime"
    folder.mkdir(exist_ok=True)
    database = root.parent / "output/onbid-retrain-20261203/auction-corpus-20261203.sqlite3"
    manifest = json.loads(database.with_suffix(".manifest.json").read_text(encoding="utf-8"))
    env = os.environ.copy()
    # Explicit isolated settings. Never start cloud providers or the old ML resident worker.
    env.update(SERVER_PORT="18086", SERVER_ADDRESS="127.0.0.1", DRIVEMATE_PROVIDER_MODE="mock",
        SPRING_DATASOURCE_URL="jdbc:h2:file:" + str(folder / "validation-db").replace("\\", "/") + ";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH",
        DRIVEMATE_ALLOW_LLM="true", DRIVEMATE_RESIDENT_PRICE="false", DRIVEMATE_MODEL_BUNDLE="",
        DRIVEMATE_PYTHON=sys.executable, DRIVEMATE_ML_WORKER=str(root / "backend/scripts/onbid_worker.py"),
        DRIVEMATE_AUCTION_WORKER=str(root / "backend/scripts/auction_evidence.py"),
        DRIVEMATE_AUCTION_DB=str(database), DRIVEMATE_AUCTION_DB_SHA256=manifest["database_sha256"],
        DRIVEMATE_VEHICLE_RAG_ENABLED="false", DRIVEMATE_LLM_DAILY_LIMIT="6", DRIVEMATE_LLM_CONCURRENCY="1",
        DRIVEMATE_CORS_ORIGINS="http://127.0.0.1:18098,http://localhost:18098",
        OPENAI_API_KEY=config["api_key"], OPENAI_MODEL=config["model"])
    for key in list(env):
        if key.startswith("DRIVEMATE_LLM_") and key.endswith("DAILY_MICROUSD"):
            raise ValueError("Do not override an inherited monetary budget.")
    classpath = str(root / "backend-spring/target/classes") + os.pathsep + str(folder / "java-libs/*")
    with (folder / "validation-backend.log").open("w", encoding="utf-8") as log:
        backend = subprocess.Popen(["C:/Program Files/Java/jdk-21.0.12/bin/java.exe", "-cp", classpath,
                                    "com.drivemate.api.DriveMateApplication"], cwd=root / "backend-spring", env=env,
                                    stdout=log, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
    web_env = os.environ.copy()
    web_env["DRIVEMATE_LOCAL_API_TARGET"] = "http://127.0.0.1:18086"
    with (folder / "validation-web.log").open("w", encoding="utf-8") as log:
        web = subprocess.Popen(["C:/Program Files/nodejs/node.exe", "scripts/serve-web-test.cjs", "18098"],
                               cwd=root, env=web_env, stdout=log, stderr=subprocess.STDOUT,
                               creationflags=subprocess.CREATE_NO_WINDOW)
    result={"backend_pid": backend.pid, "web_pid": web.pid, "url": "http://127.0.0.1:18098", "maximum_gpt_calls":6}
    (folder / "validation-processes.json").write_text(json.dumps(result), encoding="utf-8")
    print(json.dumps(result))

if __name__=="__main__":main()
