"""Illustrative breathing rates shared by ingestion and route scoring."""

BREATHING_RATES_L_MIN = {"walk": 20, "run": 50, "cycle": 40}
ROAD_FACTORS_VERSION = "none"
MODEL_VERSION = "idw-v2"


def mode_assumptions() -> dict[str, dict[str, int | str]]:
    return {mode: {"breathing_rate_l_min": rate, "road_factors_version": ROAD_FACTORS_VERSION}
            for mode, rate in BREATHING_RATES_L_MIN.items()}
