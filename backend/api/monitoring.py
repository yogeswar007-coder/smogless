"""Process-local traffic controls and bounded metrics for the loopback server."""
import math
import time
from collections import Counter, deque
from threading import Lock


def percentiles(values):
    """Nearest rank, in milliseconds."""
    ordered = sorted(values)
    return {f"p{p}_ms": round(ordered[math.ceil(len(ordered) * p / 100) - 1], 3)
            if ordered else None for p in (50, 95)}


class Monitor:
    WINDOW = 256
    DEFAULT_RATE = 2
    DEFAULT_BURST = 10

    def __init__(self, rate=DEFAULT_RATE, burst=DEFAULT_BURST, clock=time.monotonic):
        if not math.isfinite(rate) or rate < 0 or (rate and not math.isfinite(1 / rate)):
            raise ValueError("Rate must be a finite positive number or zero to disable.")
        if type(burst) is not int or burst < 1:
            raise ValueError("Burst must be a positive integer.")
        self.rate, self.burst = rate, burst
        self.clock = clock
        self.started = self.updated = clock()
        self.tokens = burst
        self.lock = Lock()
        self.statuses = Counter()
        self.counts = Counter()
        self.latencies = {}

    def retry_after(self):
        """Consume one token or return the whole seconds until one is available."""
        if not self.rate:
            return 0
        with self.lock:
            now = self.clock()
            self.tokens = min(self.burst, self.tokens + (now - self.updated) * self.rate)
            self.updated = now
            if self.tokens < 1:
                return max(1, math.ceil((1 - self.tokens) / self.rate))
            self.tokens -= 1
            return 0

    def record(self, route, status, elapsed_ms, log):
        # Only the three known /v1 operations reach this method. Never retain the log.
        with self.lock:
            self.statuses[str(status)] += 1
            if route not in self.latencies:
                self.latencies[route] = deque(maxlen=self.WINDOW)
            if status == 200:
                self.latencies[route].append(elapsed_ms)
            if "cache_hit" in log:
                self.counts["cache_hits" if log["cache_hit"] else "cache_misses"] += 1
            self.counts["cache_repairs"] += int(log.get("cache_repair", False))
            self.counts["rate_limited"] += log.get("error") == "rate_limited"
            self.counts["provider_quota"] += log.get("error") == "quota"
            self.counts["provider_failures"] += log.get("error") == "provider"

    def snapshot(self):
        with self.lock:
            return dict(
                uptime_s=int(self.clock() - self.started),
                limit=dict(requests_per_second=self.rate, burst=self.burst),
                requests=sum(self.statuses.values()), statuses=dict(self.statuses),
                counts={key: self.counts[key] for key in (
                    "cache_hits", "cache_misses", "cache_repairs", "rate_limited",
                    "provider_quota", "provider_failures")},
                window=self.WINDOW,
                latency={route: dict(samples=len(times), **percentiles(times))
                         for route, times in self.latencies.items()},
            )
