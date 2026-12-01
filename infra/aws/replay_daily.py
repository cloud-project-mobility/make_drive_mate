"""Offline daily refresh demonstration with an isolated synthetic source and durable directory."""
import argparse
import fcntl
import json
import os
import tempfile
from datetime import date
from pathlib import Path

from cycle_worker import daily


class LocalStore:
    def __init__(self, directory):
        self.root = directory
        self.root.mkdir(exist_ok=True, parents=True)

    def bytes(self, key, limit):
        with (self.root / key).open("rb") as stream:
            raw = stream.read(limit + 1)
        if len(raw) > limit:
            raise daily.RefreshError("object_limit")
        return raw

    def create(self, key, raw):
        path = self.root / key
        path.parent.mkdir(exist_ok=True, parents=True)
        with tempfile.NamedTemporaryFile(dir=path.parent) as staging:
            staging.write(raw)
            staging.flush()
            os.fsync(staging.fileno())
            try:
                os.link(staging.name, path)
            except FileExistsError:
                pass

    def read_head(self):
        try:
            raw = self.bytes(daily.HEAD, 1024 * 1024)
            return daily.digest(raw), json.loads(raw)
        except FileNotFoundError:
            return None, None

    def cas(self, etag, value):
        path = self.root / daily.HEAD
        path.parent.mkdir(exist_ok=True, parents=True)
        with path.with_suffix(".lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if self.read_head()[0] != etag:
                raise daily.Conflict("etag_changed")
            raw = daily.encode(value)
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as staging:
                staging.write(raw)
                staging.flush()
                os.fsync(staging.fileno())
            os.replace(staging.name, path)
            return daily.digest(raw)


def sample(event, price=5000000, status="0010", day="20261123"):
    return {"cltrMngNo": "fixture-car-" + event, "pbctCdtnNo": "fixture-round-1", "cltrOpbdDt": day,
            "carMdlNm": "아반떼", "cltrMkrNm": "현대자동차", "drvDstc": "38000", "yrmdl": "2023",
            "fuelCont": "휘발유", "scfbAmt": str(price), "dspsMthodCd": "0001", "pbctStatCd": status,
            "cltrUsgSclsCtgrNm": "승용차"}


def page(rows, number=1, total=None, size=1000):
    return daily.encode({"header": {"resultCode": "00"}, "body": {"pageNo": number, "numOfRows": size,
                         "totalCount": len(rows) if total is None else total, "items": {"item": rows}}})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True, help="New private directory for synthetic replay")
    root = parser.parse_args().directory
    root.mkdir(parents=True, exist_ok=False)
    store = LocalStore(root)
    for day, rows in [(24, [sample("a"), sample("b")]), (25, [sample("a", 5400000)]),
                      (26, [sample("b", status="0012")]), (26, [])]:
        status = daily.Refresh(store, date(2026, 11, day), lambda: None).run(lambda *_: page(rows))
        _, state = store.read_head()
        active = state["active"]
        manifest = json.loads(daily.load_blob(store, active["manifest_sha256"], 1024 * 1024))
        print(json.dumps({"fixture": True, "business_date": active["business_date"], "result": status,
                          "clean_events": active["clean_count"], "new": manifest["new_events"],
                          "changed": manifest["changed_events"], "query_start": manifest["query_start"],
                          "query_end": manifest["query_end"]}))
    try:
        daily.Refresh(store, date(2026, 11, 27), lambda: None).run(lambda *_: page([]))
    except daily.RefreshError as error:
        print(json.dumps({"fixture": True, "failed": str(error), "retained_date": store.read_head()[1]["active"]["business_date"]}))
    day = date(2026, 11, 27)
    try:
        daily.Refresh(store, day, lambda: None).run(lambda *_: page([sample("a", status="0002")]))
    except daily.RefreshError as error:
        print(json.dumps({"fixture": True, "failed": str(error), "retained_date": store.read_head()[1]["active"]["business_date"]}))
    result = daily.Refresh(store, day, lambda: None).run(lambda *_: page([sample("a", status="0012")]))
    active = store.read_head()[1]["active"]
    manifest = json.loads(daily.load_blob(store, active["manifest_sha256"], 1024 * 1024))
    print(json.dumps({"fixture": True, "business_date": active["business_date"], "result": result,
                      "confirmed_award_cancellations": manifest["confirmed_award_cancellations"],
                      "clean_events": active["clean_count"]}))


if __name__ == "__main__":
    os.umask(0o077)
    main()
