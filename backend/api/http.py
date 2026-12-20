import json
import os
import time
import uuid
from .adapters import Problem
from .cache import encode
from .service import compare, context, health, load, nearby_places, places, reverse_place


# Never use a caller-supplied path as a log field or metric key.
OPERATIONS = {
    ("GET", "/v1/context"): "context",
    ("GET", "/v1/replays"): "replays",
    ("GET", "/v1/places"): "places",
    ("GET", "/v1/places/reverse"): "places_reverse",
    ("GET", "/v1/places/nearby"): "places_nearby",
    ("POST", "/v1/compare"): "compare",
    ("GET", "/v1/briefing"): "briefing",
}


def handler(event, runtime=None, *, monitor=None):
    ctx = event.get("requestContext", {})
    rid = ctx.get("requestId") or str(uuid.uuid4())
    method = ctx.get("http", {}).get("method")
    path = event.get("rawPath")
    headers = {"content-type": "application/json", "vary": "Origin", "X-Request-ID": rid}
    origin = (event.get("headers") or {}).get("origin")
    allowed_origins = {value.strip() for value in os.getenv("ALLOWED_ORIGIN", "http://localhost:5173").split(",")}
    if origin and origin in allowed_origins:
        headers.update({"access-control-allow-origin": origin,
                        "access-control-allow-methods": "GET,POST,OPTIONS",
                        "access-control-allow-headers": "Content-Type",
                        "access-control-expose-headers": "Retry-After, X-Request-ID, X-Route-Cache"})
    operation = OPERATIONS.get((method, path))
    log = dict(event="request", request_id=rid, operation=operation or "unknown")
    started = time.monotonic()
    try:
        if method == "OPTIONS":
            log["operation"] = "preflight"
            status, body = 204, ""
        else:
            status = 200
            if monitor and operation:
                wait = monitor.retry_after()
                if wait:
                    headers["Retry-After"] = str(wait)
                    raise Problem(429, "rate_limited", "Local request limit reached.")
            if (method, path) == ("GET", "/health"):
                log["operation"] = "health"
                result = health()
                if result["status"] != "ok":
                    status = 503
            elif monitor and (method, path) == ("GET", "/metrics"):
                log["operation"] = "metrics"
                result = monitor.snapshot()
            elif operation == "replays":
                from .replays import catalog
                result = catalog()
            elif operation == "context":
                result = context(event.get("queryStringParameters") or {}, log)
            elif operation == "briefing":
                from .briefing import briefing
                query = event.get("queryStringParameters") or {}
                result = briefing(load(query, log)["snapshot"], query, log)
            elif operation == "places":
                result = places(event.get("queryStringParameters") or {}, log)
            elif operation == "places_reverse":
                result = reverse_place(event.get("queryStringParameters") or {}, log)
            elif operation == "places_nearby":
                result = nearby_places(event.get("queryStringParameters") or {}, log)
            elif operation == "compare":
                try:
                    raw = event.get("body") or ""
                    if len(raw) > 4096 or event.get("isBase64Encoded"):
                        raise ValueError
                    q = json.loads(raw)
                    if not isinstance(q, dict):
                        raise ValueError
                except (ValueError, RecursionError):
                    raise Problem(400, "json", "Expected a small JSON object.")
                result = compare(q, log)
            else:
                raise Problem(404, "unknown", "Unknown endpoint.")
            body = encode(dict(result, request_id=rid))
    except Problem as exc:
        status = exc.status
        log["error"] = exc.code
        body = encode(dict(request_id=rid, error=dict(code=exc.code, message=str(exc))))
    except Exception as exc:
        log["error"] = type(exc).__name__
        status = 503 if isinstance(exc, ImportError) else 502
        body = encode(dict(request_id=rid, error=dict(code="dependency", message="Backend dependency unavailable.")))
    if "cache_hit" in log and status == 200:
        headers["X-Route-Cache"] = "HIT" if log["cache_hit"] else "MISS"
    elapsed = round((time.monotonic() - started) * 1000, 3)
    if monitor and operation:
        monitor.record(operation, status, elapsed, log)
    print(encode(dict(log, status=status, elapsed_ms=elapsed)), flush=True)
    return dict(statusCode=status, headers=headers, body=body)
