"""Time interpolation for regional forecasts and recorded station fields."""

from bisect import bisect_left
from collections import defaultdict
from datetime import datetime, timedelta
import math
from typing import Any, Sequence

from .geo import valid_point
from .providers import UNIT, pm25_unit, station_preference, utc, valid_hourly_coverage, valid_pm25


HOUR = timedelta(hours=1)


def hour_bracket(times: Sequence[datetime], target: datetime) -> tuple[datetime, datetime] | None:
    """Find an exact timestamp or two consecutive hourly labels around it."""
    index = bisect_left(times, target)
    if index < len(times) and times[index] == target:
        return times[index], times[index]
    if 0 < index < len(times) and times[index] - times[index - 1] == HOUR:
        return times[index - 1], times[index]
    return None


def linear_value(left: float, right: float, start: datetime, end: datetime, target: datetime) -> float:
    if start == end:
        return left
    fraction = (target - start) / (end - start)
    return (1 - fraction) * left + fraction * right


def forecast_values(curve: Sequence[dict[str, Any]]) -> dict[datetime, Any] | None:
    """Index regional model values by valid time, retaining missing concentrations."""
    values: dict[datetime, Any] = {}
    try:
        for row in curve:
            stamp = utc(row["time_utc"])
            if stamp in values or not pm25_unit(row.get("unit", UNIT)):
                return None
            values[stamp] = row.get("pm25_ug_m3")
    except (KeyError, TypeError, ValueError, AttributeError):
        return None
    return values


def hourly_value(curve: Sequence[dict[str, Any]], target: datetime) -> float | None:
    """Read an hourly curve at a valid time without extrapolating or filling gaps."""
    values = forecast_values(curve)
    if values is None:
        return None
    bracket = hour_bracket(sorted(values), target)
    if bracket is None:
        return None
    left, right = bracket
    if not valid_pm25(values[left]) or not valid_pm25(values[right]):
        return None
    return linear_value(values[left], values[right], left, right, target)


def covers_hourly_window(times: Sequence[datetime], start: datetime, end: datetime) -> bool:
    """Check that a whole journey is bracketed by consecutive supported hours."""
    first = hour_bracket(times, start)
    last = hour_bracket(times, end)
    if start > end or first is None or last is None:
        return False
    window = times[bisect_left(times, first[0]):bisect_left(times, last[1]) + 1]
    return all(right - left == HOUR for left, right in zip(window, window[1:]))


def regional_ratio(curve: Sequence[dict[str, Any]], anchor: datetime, target: datetime) -> float | None:
    """Return the regional model's relative change from the station reference hour."""
    if target < anchor:
        return None
    baseline = hourly_value(curve, anchor)
    later = hourly_value(curve, target)
    if baseline is None or baseline <= 0 or later is None:
        return None
    ratio = later / baseline
    return ratio if math.isfinite(ratio) else None


def recorded_hours(series: Sequence[dict[str, Any]]) -> dict[datetime, dict[str, dict[str, Any]]]:
    """Index normalized measured station-hour rows by timestamp and station ID."""
    hours: dict[datetime, dict[str, dict[str, Any]]] = defaultdict(dict)
    for row in series:
        try:
            stamp = utc(row["observed_at_utc"])
            station_id = row["station_id"]
            if (isinstance(station_id, str) and station_id and valid_pm25(row.get("pm25_ug_m3"))
                    and valid_point(row.get("lon"), row.get("lat"))
                    and valid_hourly_coverage(row.get("coverage_pct", 100))
                    and pm25_unit(row.get("unit", UNIT))):
                previous = hours[stamp].get(station_id)
                if previous is None or station_preference(row) < station_preference(previous):
                    hours[stamp][station_id] = row
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
    return dict(hours)
