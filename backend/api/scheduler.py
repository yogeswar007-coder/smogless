"""One local refresh worker per running development server."""
import json
import threading
import time
from datetime import datetime, timezone

from . import adapters, service
from .cache import encode
from .synthetic import SyntheticAdapters


def stamp(epoch):
    return service.iso(datetime.fromtimestamp(epoch, timezone.utc).replace(microsecond=0))


def validate_demo(bundle):
    """Exercise every mode before replacing the last usable synthetic bundle."""
    demo = SyntheticAdapters(bundle, "standard")
    snapshot = demo.fetch()
    service.validate_snapshot(snapshot, "synthetic")
    query = bundle["query"]
    start, end = [service.point(query[k], True) for k in ("start", "end")]
    if start == end or not bundle["route_provenance"]:
        raise ValueError("Invalid demo trip")
    sample = json.loads((service.FIXTURES / "request.json").read_text())
    if query != {k: sample[k] for k in ("start", "end", "mode")}:
        raise ValueError("Fixture does not match the sample trip")
    date_local = sample["date_local"]
    first = service.utc(date_local + "T00:30:00Z")
    if service.utc(snapshot["hourly_curve"][0]["time_utc"]) > first:
        raise ValueError("Missing demo departure")
    for mode in ("walk", "run", "cycle"):
        routes = demo.candidates(start, end, mode)
        service.validate_routes(routes)
        service.check_arrival(first, routes, service.utc(snapshot["hourly_curve"][-1]["time_utc"]))
        encode(service.departures(first, routes, snapshot, mode, demo))


class Scheduler:
    DEMO_KEY = "DEMO#validated"

    def __init__(self, mode, seconds):
        if mode not in ("synthetic", "live") or seconds < 1:
            raise ValueError("Invalid refresh configuration")
        self.mode = mode
        self.seconds = seconds
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True, name="smogless-refresh")
        self.status = dict(mode=mode, interval_s=seconds, state="starting", failures=0,
                           last_attempt_utc=None, last_success_utc=None, next_attempt_utc=None,
                           error=None)

    def demo_bundle(self):
        bundle = service.cache.read(self.DEMO_KEY)
        if not bundle:
            raise adapters.Problem(503, "demo_missing", "No validated synthetic data yet.")
        if self.status["state"] == "failed":
            snapshot = bundle["snapshot"]
            snapshot.setdefault("warnings", []).append("Refresh failed. Using the last validated demo.")
        return bundle

    def tick(self):
        state = dict(self.status, last_attempt_utc=stamp(time.time()), state="refreshing",
                     next_attempt_utc=None)
        self.status = state
        try:
            if self.mode == "synthetic":
                data = json.loads((service.FIXTURES / "synthetic.json").read_text())
                validate_demo(data)
                service.cache.write(self.DEMO_KEY, data)
            else:
                snapshot = adapters.fetch()
                fetched = service.validate_snapshot(snapshot, "live")
                service.cache.publish(snapshot, fetched)
        except Exception as exc:
            # Do not print provider exceptions: they may contain credentials.
            state = dict(state, state="failed", failures=state["failures"] + 1,
                         error=exc.code if isinstance(exc, adapters.Problem) else type(exc).__name__)
        else:
            state = dict(state, state="ok", failures=0, last_success_utc=stamp(time.time()), error=None)
        self.status = dict(state, next_attempt_utc=stamp(time.time() + self.seconds))
        print(encode(dict(event="refresh", **self.status)), flush=True)

    def _run(self):
        while not self.stop_event.wait(self.seconds):
            self.tick()

    def start(self):
        self.tick()
        self.thread.start()

    def stop(self):
        self.stop_event.set()
        self.thread.join(timeout=2)
