"""Run the exported Expo web app and persistent local Spring API in the foreground."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
HEALTH = "http://127.0.0.1:18085/api/v1/health"
WEB = "http://127.0.0.1:8081/"


def ready(url):
    try:
        with urllib.request.urlopen(url, timeout=2) as response:
            return response.status == 200 and (url != HEALTH or json.load(response).get("status") == "ok")
    except (ValueError, OSError):
        return False


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=30)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["start", "status"], nargs="?", default="start")
    if parser.parse_args().action == "status":
        status = {"api_ready": ready(HEALTH), "web_ready": ready(WEB)}
        print(json.dumps(status))
        return 0 if all(status.values()) else 1
    jar = ROOT / "backend-spring/target/drivemate-api-0.2.0.jar"
    if not jar.is_file() or not (ROOT / "dist/index.html").is_file():
        parser.error("먼저 npm run build:backend 및 npm run export:web를 실행하세요.")
    for port in (18085, 8081):
        with socket.socket() as probe:
            if os.name != "nt":
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(("127.0.0.1", port))
                probe.listen(1)
            except OSError:
                parser.error(f"포트 {port}를 사용 중입니다. 기존 서버를 확인하세요.")
    env = dict(os.environ, SERVER_ADDRESS="127.0.0.1", SERVER_PORT="18085")
    env.pop("DEBUG", None)
    env.setdefault("DRIVEMATE_PROVIDER_MODE", "mock")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    with ExitStack() as children:
        api = subprocess.Popen(["java", "-jar", str(jar)], cwd=ROOT/"backend-spring", env=env)
        children.callback(stop, api)
        deadline = time.monotonic() + 120
        while not ready(HEALTH):
            if api.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("Spring API 준비 상태 확인에 실패했습니다.")
            time.sleep(.25)
        # The static preview receives only Node/OS settings. API credentials stay with Spring.
        public_env = {k: os.environ[k] for k in ("PATH", "HOME", "LANG", "SYSTEMROOT") if k in os.environ}
        web = subprocess.Popen(["node", "scripts/serve-web-test.cjs", "8081"], cwd=ROOT,
                               env={**public_env, "DRIVEMATE_LOCAL_API_TARGET": "http://127.0.0.1:18085"})
        children.callback(stop, web)
        while not ready(WEB):
            if web.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("웹 서버 준비 상태 확인에 실패했습니다.")
            time.sleep(.25)
        print("DriveMate http://127.0.0.1:8081/  ·  종료 Ctrl+C", flush=True)
        while web.poll() is None and api.poll() is None:
            time.sleep(1)
        raise RuntimeError("로컬 서버가 예기치 않게 종료됐습니다.")


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        pass
