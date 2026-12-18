"""Measure synthetic /v1/compare over loopback with a disposable SQLite cache."""
import argparse
import json
import os
import platform
import sqlite3
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, redirect_stdout
from http.client import HTTPConnection
from pathlib import Path

from api.monitoring import Monitor, percentiles
from local import LocalServer, ROOT


def measure(port, database, samples, workers):
    payload = (ROOT / "fixtures/request.json").read_bytes()
    expected = json.loads((ROOT / "fixtures/compare.json").read_text())
    for key in ("request_id", "generated_at_utc"):
        del expected[key]
    if json.loads(payload).get("data_mode") != "synthetic" or expected["data_mode"] != "synthetic":
        raise ValueError("Benchmark requires the synthetic fixtures.")

    def request(cache_state):
        started = time.perf_counter()
        with closing(HTTPConnection("127.0.0.1", port, timeout=10)) as connection:
            connection.request("POST", "/v1/compare", payload, {"Content-Type": "application/json"})
            response = connection.getresponse()
            raw = response.read()
            elapsed = (time.perf_counter() - started) * 1000
        result = json.loads(raw)
        if response.status != 200 or response.getheader("X-Route-Cache") != cache_state:
            raise RuntimeError(f"Expected HTTP 200 and cache {cache_state}, got {response.status} "
                               f"and {response.getheader('X-Route-Cache')}")
        if not result.pop("request_id") or not result.pop("generated_at_utc") or result != expected:
            raise RuntimeError("Synthetic comparison differs from the reference response.")
        return elapsed

    request("MISS")  # Exclude first-use imports and setup.
    cold = []
    with closing(sqlite3.connect(database)) as db:
        for _ in range(samples):
            # Reset only candidates in this benchmark's temporary DB, outside the timer.
            with db:
                db.execute("DELETE FROM documents WHERE pk GLOB 'ROUTE#synthetic#*'")
            cold.append(request("MISS"))
    warm = [request("HIT") for _ in range(samples)]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        concurrent = list(pool.map(request, ["HIT"] * samples))
    return {
        "endpoint": "POST /v1/compare",
        "data_mode": "synthetic",
        "python": platform.python_version(),
        "samples_per_case": samples,
        "rate_limit_enabled": False,
        "cache_miss": percentiles(cold),
        "cache_hit": percentiles(warm),
        "concurrent_hits": dict(workers=workers, **percentiles(concurrent)),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", type=int, default=100, help="Requests per case")
    parser.add_argument("--workers", type=int, default=4, help="Concurrent clients")
    args = parser.parse_args()
    if not 1 <= args.workers <= args.samples:
        parser.error("Use at least one worker and at least as many samples as workers.")

    with tempfile.TemporaryDirectory(dir=ROOT.parent) as folder, \
            open(os.devnull, "w") as sink, redirect_stdout(sink):
        database = Path(folder) / "benchmark.sqlite3"
        os.environ["SMOGLESS_LOCAL_DB"] = str(database)
        from api import service
        from api.scheduler import Scheduler
        service.scheduler = Scheduler("synthetic", 3600)
        service.scheduler.tick()
        with LocalServer(0, Monitor(rate=0)) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                report = measure(server.server_port, database, args.samples, args.workers)
            finally:
                server.shutdown()
                worker.join()
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
