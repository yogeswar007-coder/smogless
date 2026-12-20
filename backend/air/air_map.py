"""Compact pilot-area reference grid and temporal multipliers for map exploration."""

from typing import Any

from .geo import PILOT_BOUNDS
from .model import interpolate_background
from .providers import iso, utc
from .temporal import regional_ratio


def air_map(snapshot: dict[str, Any], size: int = 12) -> dict[str, Any]:
    anchor = utc(snapshot["anchor_utc"])
    west, south, east, north = PILOT_BOUNDS
    dx, dy = (east - west) / size, (north - south) / size
    cells = []
    for x in range(size):
        for y in range(size):
            left, bottom = west + x * dx, south + y * dy
            estimate = interpolate_background(left + dx / 2, bottom + dy / 2, snapshot["stations"], iso(anchor))
            cells.append({"bounds": [left, bottom, left + dx, bottom + dy],
                          "pm25_ug_m3": estimate["pm25_ug_m3"], "quality": estimate["quality"]})
    times = [anchor, *(utc(row["time_utc"]) for row in snapshot["hourly_curve"] if utc(row["time_utc"]) > anchor)]
    hours = []
    for stamp in times:
        ratio = 1.0 if stamp == anchor else regional_ratio(snapshot["hourly_curve"], anchor, stamp)
        hours.append({"time_utc": iso(stamp), "factor": ratio})
    return {"anchor_utc": iso(anchor), "cells": cells, "hours": hours}
