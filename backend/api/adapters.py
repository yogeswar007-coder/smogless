"""Only integration points for teammates' Python modules."""
import time
from urllib.error import HTTPError, URLError


class Problem(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code


def provider(fn, *args, **kwargs):
    for attempt in range(2):
        try:
            return fn(*args, **kwargs)
        except (TimeoutError, ConnectionError, URLError) as exc:
            status = getattr(exc, "code", 0)
            if status == 429:
                raise Problem(429, "quota", "Provider quota reached. Try later.") from exc
            if attempt or (isinstance(exc, HTTPError) and status < 500):
                raise Problem(502, "provider", "Provider request failed.") from exc
            time.sleep(0.25)


def fetch():
    from air.providers import fetch_snapshot
    return provider(fetch_snapshot)


def candidates(*args):
    from routing.provider import get_candidate_routes
    return provider(get_candidate_routes, *args)


def round_trip_candidates(*args, **kwargs):
    from routing.provider import get_round_trip_candidates
    return provider(get_round_trip_candidates, *args, **kwargs)


def score(*args):
    from air.exposure import score_route
    return score_route(*args)


def rank(*args):
    from routing.rank import rank_candidates
    return rank_candidates(*args)
