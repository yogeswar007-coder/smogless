# Member 1 progress log

## 2026-12-18 — Phase 1 feasibility

- Reviewed shared README and all member specifications. Repository contains documentation only, on `main` with existing uncommitted documentation changes. Team interfaces are already specified.
- Created temporary isolated environment at `/tmp/breathroute-air-venv` using Python 3.13.11. No additional dependencies needed for feasibility. Agree production Python version with M3 before pinning shared dependencies.
- Provisional probe centroid (lon, lat) = (77.215, 28.61), from shared example. Discovery bbox (west, south, east, north) = (77.10, 28.50, 77.35, 28.75). Team pilot bounds remain pending.
- Open-Meteo request succeeded with HTTP 200, retrieved approximately 2026-12-18T13:52:33Z. Raw response at `backend/air/feasibility/open_meteo_2026-12-18.json`.
- Request: `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=28.61&longitude=77.215&hourly=pm2_5&timezone=GMT&domains=cams_global&past_days=1&forecast_days=2`.
- Attribution: Open-Meteo and CAMS global atmospheric composition forecasts. See [provider documentation](https://open-meteo.com/en/docs/air-quality-api) for attribution and terms. Captured model output includes past and future valid times; forecast issuance time is absent from response. This is a raw forecast probe, not a complete snapshot or measured station replay.
- Returned grid coordinate (77.20001, 28.599998); UTC offset 0; PM2.5 unit μg/m³. 72 timestamps from Dec 17 00:00 to Dec 19 23:00 UTC with zero null values, range 29.8–234.2 μg/m³. Dec 19 departure window 00:30–04:00 UTC is covered, with remaining hours for route duration. Final maximum duration remains a team decision.
- OpenAQ request `https://api.openaq.org/v3/locations?bbox=77.10,28.50,77.35,28.75&parameters_id=2&limit=100` returned HTTP 401, requiring X-API-Key. OPENAQ_API_KEY was absent. No verified station count, freshness, alignment or historical coverage yet. [Authentication docs](https://docs.openaq.org/using-the-api/api-key). [Public archive fallback](https://docs.openaq.org/aws/about) may support recorded observations once station IDs are identified.
- Initial network requests failed DNS in sandbox; approved network retry succeeded. No credentials captured.

## Planned sequence

1. Finish feasibility: authenticate OpenAQ, inspect stationary PM2.5 sensors and source units, query latest plus hourly measurements, count aligned fresh stations (target ≥3, aim ≥5), inspect history and provenance. Agree pilot bounds with M2/M3/M4.
2. Build provider adapters and normalized snapshot/replay export with tests for units, time alignment, invalid values and missing hours.
3. Build IDW and temporal interpolation with coverage flags. Start with p=2, evaluate radius and neighbor count after station inspection. Use station-anchored CAMS ratio for forecast time and measured hourly fields for replay. Road factors default to 1.
4. Integrate dose over segment midpoint arrival times; test units, missing estimates and deterministic results. Hand off `estimate_pm25` and `score_route` to M2/M3.
5. Leave-one-station-out validation with identical folds for IDW and simple baselines. Report actual MAE/RMSE and sample counts; evaluate sensitivity and hand report to M4.
6. Joint real-route benchmark and replay handoff, model documentation and integration verification.

## Blockers and decisions pending

- OpenAQ credential and real station coverage are unresolved. Phase 1 remains open; later models are unimplemented.
- Pilot area, longest supported duration, M3 Python runtime and historical replay date need agreement.
- Station validation cannot establish street-level or inhaled-dose accuracy. CAMS global native resolution is approximately 45 km / three hours despite hourly API output. Road adjustments are illustrative sensitivity assumptions.
