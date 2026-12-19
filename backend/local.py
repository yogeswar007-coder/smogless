"""Loopback-only development server with automatic refresh and replay import."""
import argparse
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit
from api.monitoring import Monitor

ROOT = Path(__file__).resolve().parent
DOCS = ROOT.parent / "docs"
STATIC = {
    "/": (ROOT / "console.html", "text/html; charset=utf-8"),
    "/example.json": (ROOT / "fixtures/request.json", "application/json"),
    "/openapi.json": (DOCS / "openapi.json", "application/json"),
    "/docs": (DOCS / "swagger/index.html", "text/html; charset=utf-8"),
    "/docs/": (DOCS / "swagger/index.html", "text/html; charset=utf-8"),
    "/docs/swagger-ui.css": (DOCS / "swagger/swagger-ui.css.gz", "text/css"),
    "/docs/swagger-ui-bundle.js": (DOCS / "swagger/swagger-ui-bundle.js.gz", "text/javascript"),
}


class API(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Avoid logging query strings.

    def respond(self, status, headers, data):
        self.send_response(status)
        for key, value in headers.items():
            self.send_header(key, value)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def dispatch(self):
        from api.http import handler
        url = urlsplit(self.path)
        if self.command == "GET" and url.path in STATIC:
            path, content_type = STATIC[url.path]
            headers = {"Content-Type": content_type}
            if path.suffix == ".gz":
                headers["Content-Encoding"] = "gzip"
            return self.respond(200, headers, path.read_bytes())
        try:
            size = int(self.headers.get("Content-Length", 0))
        except ValueError:
            size = 0
        result = handler({
            "requestContext": {"http": {"method": self.command}},
            "rawPath": url.path,
            "queryStringParameters": dict(parse_qsl(url.query, keep_blank_values=True)),
            "headers": {"origin": self.headers.get("Origin")},
            "body": self.rfile.read(size).decode(errors="replace") if 0 < size <= 4096 else ""
        }, monitor=self.server.monitor)
        self.respond(result["statusCode"], result["headers"], result["body"].encode())

    do_OPTIONS = do_GET = do_POST = dispatch


class LocalServer(ThreadingHTTPServer):
    def __init__(self, port, monitor):
        self.monitor = monitor
        super().__init__(("127.0.0.1", port), API)


def warn_old_python():
    """The synthetic demo runs on 3.9, but backend/air/ (live data, scoring, tests) needs 3.10+."""
    if sys.version_info < (3, 10):
        print(f"Warning: Python {sys.version.split()[0]} detected. The synthetic demo works, but live air data "
              "and the test suite need Python 3.10 or newer. Use Python 3.12, which matches the Lambda runtime.",
              file=sys.stderr)


def main():
    warn_old_python()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", nargs="?", choices=["serve", "ingest", "import-replay", "list-replays"], default="serve")
    parser.add_argument("--bundle", type=Path, help="Recorded JSON file for import-replay")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--rate", type=float, default=Monitor.DEFAULT_RATE,
                        help="Shared /v1 requests per second (default 2, zero disables)")
    parser.add_argument("--burst", type=int, default=Monitor.DEFAULT_BURST,
                        help="Maximum accumulated requests (default 10)")
    parser.add_argument("--snapshot", type=Path, help="Import a normalized live snapshot with ingest")
    parser.add_argument("--refresh", choices=("synthetic", "live", "off"), default="synthetic",
                        help="Refresh the test fixture, fetch real data explicitly, or disable scheduling")
    parser.add_argument("--interval", type=int, default=3600, help="Seconds between refreshes")
    args = parser.parse_args()
    if args.interval < 1 or (args.refresh == "live" and args.interval < 60):
        parser.error("Use a positive interval (at least 60 seconds for live providers).")
    if args.snapshot and args.command != "ingest":
        parser.error("--snapshot requires ingest")
    # Select local storage before loading the shared API. Never use AWS in this launcher.
    os.environ["SMOGLESS_LOCAL_DB"] = str(ROOT.parent / ".local" / "smogless.sqlite3")
    from api.service import cache, validate_snapshot
    if bool(args.bundle) != (args.command == "import-replay"):
        parser.error("Use import-replay --bundle FILE")
    if args.command == "list-replays":
        from api.replays import catalog
        print(json.dumps(catalog(), indent=2))
        return
    if args.command == "import-replay":
        from api.replays import import_bundle, INVALID
        try:
            print("Imported replay:", import_bundle(args.bundle))
        except FileExistsError:
            parser.error("Replay ID already exists. Choose a new ID.")
        except INVALID as exc:
            parser.error(f"Replay rejected ({type(exc).__name__}). Check the bundle against docs/TEAM_HANDOFF.md.")
        return
    if args.command == "ingest":
        from api import adapters
        try:
            snapshot = json.loads(args.snapshot.read_text()) if args.snapshot else adapters.fetch()
            timestamp = validate_snapshot(snapshot, "live")
            cache.publish(snapshot, timestamp)
        except ImportError:
            parser.error("Install Member 1's air.providers module or pass --snapshot FILE.")
        except (ValueError, KeyError, OSError, TypeError, AttributeError, adapters.Problem) as exc:
            parser.error(f"Snapshot rejected ({type(exc).__name__}). Check data, timestamps and source.")
        print("Latest snapshot:", cache.read("LATEST#pilot"))
        return

    try:
        monitor = Monitor(args.rate, args.burst)
    except ValueError as exc:
        parser.error(str(exc))
    with LocalServer(args.port, monitor) as server:
        from api import service
        from api.scheduler import Scheduler
        if args.refresh != "off":
            service.scheduler = Scheduler(args.refresh, args.interval)
            service.scheduler.start()
        print(f"Smogless local API at http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if service.scheduler:
                service.scheduler.stop()


if __name__ == "__main__":
    main()
