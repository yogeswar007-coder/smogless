"""Build the December smog calendar from measured OpenAQ station hours.

Run from the repository root with OPENAQ_API_KEY set:
    python3 backend/smog_calendar.py
    python3 backend/smog_calendar.py --start 2026-12-01 --output frontend/public/smog-calendar.json

How a morning is measured (only measured readings, nothing estimated):
- Morning: hourly readings for the hours ending 07:00, 08:00, 09:00 and 10:00 IST,
  so 06:00 to 10:00.
- A station's morning: the mean of those readings, counted only with at least 3 of the 4 hours.
- The city's morning: the mean of the counted stations, and only with at least 3 of them;
  otherwise the day is shown as "not enough data".
"""

import argparse
import json
import math
import os
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parent))

from air.providers import OPENAQ_URL, discover_stations, fetch_station_hours, iso, monitor_sensors, utc  # noqa: E402

IST = timezone(timedelta(hours=5, minutes=30))
MORNING_HOUR_ENDS = (7, 8, 9, 10)  # IST: the hours 06-07, 07-08, 08-09 and 09-10
MIN_HOURS = 3
MIN_STATIONS = 3
PAUSE_S = 5  # between stations: each needs up to ~5 pages, and OpenAQ allows 60 requests a minute
ROOT = Path(__file__).resolve().parents[1]


def morning_of(observed_at_utc: str) -> date | None:
    """The IST date whose morning this hourly reading belongs to, or None if it's outside 06:00-10:00."""
    end = utc(observed_at_utc).astimezone(IST)
    return end.date() if end.minute == 0 and end.hour in MORNING_HOUR_ENDS else None


def station_mornings(observations: list[dict[str, Any]]) -> dict[str, dict[date, float]]:
    """Each station's morning mean, by day, for mornings with enough hours."""
    hours: dict[tuple[str, date], dict[str, float]] = {}
    for row in observations:
        day = morning_of(row["observed_at_utc"])
        if day is not None:
            hours.setdefault((row["station_id"], day), {})[row["observed_at_utc"]] = row["pm25_ug_m3"]
    result: dict[str, dict[date, float]] = {}
    for (station_id, day), readings in hours.items():
        if len(readings) >= MIN_HOURS:
            result.setdefault(station_id, {})[day] = math.fsum(readings.values()) / len(readings)
    return result


def build_calendar(stations: list[dict[str, Any]], observations: list[dict[str, Any]],
                   first: date, last: date, fetched_at: datetime) -> dict[str, Any]:
    """The calendar document the app reads: one entry per day, with every counted station's value."""
    mornings = station_mornings(observations)
    used = [s for s in stations if s["station_id"] in mornings]
    days = []
    day = first
    while day <= last:
        values = {s["station_id"]: round(mornings[s["station_id"]][day], 1)
                  for s in used if day in mornings[s["station_id"]]}
        city = round(math.fsum(values.values()) / len(values), 1) if len(values) >= MIN_STATIONS else None
        days.append(dict(date=day.isoformat(), city_pm25=city, station_count=len(values), stations=values))
        day += timedelta(days=1)
    return dict(
        window_local="06:00-10:00 IST", unit="µg/m³",
        rules=dict(min_hours_per_station=MIN_HOURS, min_stations_per_day=MIN_STATIONS),
        fetched_at_utc=iso(fetched_at), source="OpenAQ v3 hourly PM2.5 from fixed monitoring stations",
        source_url=OPENAQ_URL,
        stations=[dict(station_id=s["station_id"], name=s["name"], lon=s["lon"], lat=s["lat"], provider=s["provider"])
                  for s in used],
        days=days)


def last_complete_morning(now: datetime) -> date:
    """Today if its 10:00 IST has passed, else yesterday."""
    local = now.astimezone(IST)
    return local.date() if local.hour >= 10 else local.date() - timedelta(days=1)


def fetch_with_retry(station: dict[str, Any], start: datetime, end: datetime, key: str) -> list[dict[str, Any]] | None:
    """One station's hours. Retries OpenAQ's rate limits (429) and server faults (5xx) up to 3 times;
    returns None if the station still fails, so one bad station doesn't lose the others."""
    for attempt in range(1, 4):
        try:
            return fetch_station_hours(station, start, end, key)
        except HTTPError as exc:
            if exc.code != 429 and exc.code < 500:
                raise
            wait = 60 if exc.code == 429 else 10 * attempt
            print(f"  OpenAQ error {exc.code} (try {attempt} of 3): waiting {wait} s", flush=True)
            time.sleep(wait)
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--start", type=date.fromisoformat, default=date(2026, 12, 1), help="First morning (IST date)")
    parser.add_argument("--output", type=Path, default=ROOT / "frontend" / "public" / "smog-calendar.json")
    args = parser.parse_args()
    key = os.environ.get("OPENAQ_API_KEY")
    if not key:
        parser.error("Set OPENAQ_API_KEY first (see the docstring at the top of this file).")

    now = datetime.now(timezone.utc).replace(microsecond=0)  # whole seconds: every browser can read the time
    last = last_complete_morning(now)
    start = datetime(args.start.year, args.start.month, args.start.day, 6, tzinfo=IST).astimezone(timezone.utc)
    end = datetime(last.year, last.month, last.day, 10, tzinfo=IST).astimezone(timezone.utc)

    # One sensor per station, and only stations that reported something during the period.
    stations, seen = [], set()
    for s in monitor_sensors(discover_stations(key)):
        if s["station_id"] not in seen and s["location_last_utc"] and utc(s["location_last_utc"]) >= start:
            seen.add(s["station_id"])
            stations.append(s)
    print(f"{len(stations)} stations; mornings {args.start} to {last}", flush=True)

    observations = []
    for i, station in enumerate(stations, 1):
        rows = fetch_with_retry(station, start, end + timedelta(hours=1), key)
        if rows is None:
            print(f"  {i}/{len(stations)} {station['name']}: skipped, OpenAQ kept failing", flush=True)
        else:
            print(f"  {i}/{len(stations)} {station['name']}: {len(rows)} hours", flush=True)
            observations.extend(rows)
        time.sleep(PAUSE_S)

    calendar = build_calendar(stations, observations, args.start, last, now)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(calendar, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    counted = [d for d in calendar["days"] if d["city_pm25"] is not None]
    print(f"Wrote {args.output} ({len(counted)} of {len(calendar['days'])} mornings with enough data, "
          f"{len(calendar['stations'])} stations)")


if __name__ == "__main__":
    main()
