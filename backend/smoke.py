"""Use a supplied API URL or start an ephemeral loopback server."""
import json
import os
import sys
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from local import LocalServer, Monitor, ROOT


def check(base, origin):
    def send(path, method, data=None, source=origin):
        headers = {"Origin": source, "Content-Type": "application/json"}
        with urlopen(Request(base + path, data, headers, method=method), timeout=10) as r:
            assert r.headers.get("Access-Control-Allow-Origin") == (origin if source == origin else None)
            if method == "OPTIONS":
                assert r.status == 204
                return
            return json.load(r)
    send("/v1/compare", "OPTIONS")
    send("/v1/compare", "OPTIONS", source="https://invalid.example")
    context = send("/v1/context?data_mode=synthetic", "GET")
    result = send("/v1/compare", "POST", (ROOT / "fixtures/request.json").read_bytes())
    assert context["snapshot_id"] == result["snapshot_id"] and context["stations"]
    assert result["data_mode"] == "synthetic" and len(result["options"]) == 8
    print("Synthetic HTTP and CORS checks passed")


def check_limit(base, origin, clock):
    # check() consumed the two initial tokens. No sleeps or changes to a running app.
    request = Request(base + "/v1/context?data_mode=synthetic", headers={"Origin": origin})
    try:
        urlopen(request, timeout=10).close()
    except HTTPError as error:
        with error:
            assert error.code == 429 and json.load(error)["error"]["code"] == "rate_limited"
            assert error.headers["Retry-After"] == "1"
            assert "Retry-After" in error.headers["Access-Control-Expose-Headers"]
    else:
        raise AssertionError("Expected local throttling")
    with urlopen(base + "/metrics", timeout=10) as response:
        stats = json.load(response)
        assert stats["statuses"] == {"200": 2, "429": 1}
        assert stats["counts"]["rate_limited"] == 1
    clock[0] += 1
    with urlopen(request, timeout=10) as response:
        assert response.status == 200
    print("Local throttling, metrics and recovery passed")


if __name__ == "__main__":
    origin = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:5173"
    if len(sys.argv) > 1:
        check(sys.argv[1].rstrip("/"), origin)
    else:
        os.environ.pop("TABLE_NAME", None)
        os.environ.pop("SMOGLESS_LOCAL_DB", None)
        clock = [0]
        with LocalServer(0, Monitor(rate=1, burst=2, clock=lambda: clock[0])) as server:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                base = "http://127.0.0.1:%s" % server.server_port
                check(base, origin)
                check_limit(base, origin, clock)
            finally:
                server.shutdown()
