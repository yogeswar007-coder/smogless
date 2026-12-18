import time
import uuid
from . import adapters
from .service import validate_snapshot, cache
from .cache import encode


def handler(event, runtime=None):
    started = time.monotonic()
    log = {"request_id": getattr(runtime, "aws_request_id", str(uuid.uuid4()))}
    try:
        snapshot = adapters.fetch()
        timestamp = validate_snapshot(snapshot, "live")
        cache.publish(snapshot, timestamp)
        log.update(status="stored", snapshot_age_s=int(time.time()-timestamp))
        return {"snapshot_id": snapshot["snapshot_id"]}
    except Exception as exc:
        log.update(status="failed", error=type(exc).__name__)
        raise RuntimeError("Snapshot refresh failed") from None
    finally:
        print(encode(dict(log, elapsed_ms=round((time.monotonic()-started)*1000))))
