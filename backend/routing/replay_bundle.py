"""Pair a measured M1 snapshot with one evaluated M2 route case for M3."""

import argparse
import json
from pathlib import Path
from typing import Any

from .benchmark import write_report


def build_bundle(snapshot: dict[str, Any], report: dict[str, Any],
                 pair: list[str], replay_id: str) -> dict[str, Any]:
    if (snapshot.get("data_mode") != "recorded" or not snapshot.get("station_series")
            or snapshot["snapshot_id"] != report["snapshot_id"]
            or snapshot["model_version"] != report["model_version"]):
        raise ValueError("Benchmark and measured snapshot must match")
    matches = [case for case in report["cases"] if case["pair"] == pair and case["status"] == "scored"]
    if len(matches) != 1:
        raise ValueError("Choose one successfully scored benchmark pair")
    case = matches[0]
    provenance = case["route_provenance"]
    return {
        "manifest": {"replay_id": replay_id, "snapshot_id": snapshot["snapshot_id"],
                     "date_local": report["date_local"],
                     "source": "; ".join(snapshot["sources"]) + "; " + provenance["provider"],
                     "license": "Route attribution: " + provenance["attribution"]
                     + ". Monitoring-source redistribution terms pending review; internal evaluation only.",
                     "forecast_issued_at_utc": snapshot["provenance"]["forecast_issued_at_utc"],
                     "route_retrieval": provenance,
                     "run_speed_km_h": report["run_speed_km_h"]},
        "snapshot": snapshot,
        "query": case["query"],
        "routes": case["routes"],
        "route_provenance": provenance["attribution"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("benchmark", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--pair", nargs=2, required=True)
    parser.add_argument("--replay-id", required=True)
    args = parser.parse_args()
    bundle = build_bundle(json.loads(args.snapshot.read_text()), json.loads(args.benchmark.read_text()),
                          args.pair, args.replay_id)
    write_report(args.output, bundle)
    print(f"Prepared {len(bundle['routes'])} recorded routes for {args.replay_id}")


if __name__ == "__main__":
    main()
