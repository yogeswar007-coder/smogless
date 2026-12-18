# Member 1 integration handoff — idw-v2

Updated 18 December 2026. The air-quality engine is ready for local integration with the existing M3 backend. The service area remains `[77.17, 28.57, 77.26, 28.66]` in WGS84 longitude/latitude, with a 5 km monitoring buffer. The remote branch check found `main` and `feat/cloud`; M2 routing and M4 frontend modules are still pending in this checkout. Model changes are being kept local at the owner's request.

## Ready and verified

| Component | Status |
| --- | --- |
| `air.providers.fetch_snapshot()` | Real OpenAQ + Open-Meteo ingestion with colocated-site deduplication |
| `air.model.estimate_pm25()` | Spatial IDW plus live forecast and recorded station-hour interpolation |
| `air.exposure.score_route()` | Midpoint-time dose integration, weighted mean, distance and quality flags |
| Validation report | 244 evaluated station-hours with buffered monitoring, version `idw-v2` |
| Local `GET /v1/context` | HTTP 200 with a fresh real snapshot and the validation report automatically attached |
| Isolated `POST /v1/compare` contract test | M3 HTTP handler and real M1 scorer returned 16 estimates for two synthetic M2 test paths across eight departures; candidate cache MISS then HIT |
| Measured-only replay air snapshot | Dec 17, 06:00–13:00 IST; 17 complete monitor sites and 136 station-hours |
| Normal live route comparison | HTTP 503 pending the real M2 routing and ranking modules |

The validation report evaluates background spatial interpolation; its updated full-report MAE is 34.37 µg/m³ and RMSE is 45.86 µg/m³ on 244 successful folds. The matched comparisons in the [shared README](../README.md#current-air-quality-model-idw-v2-18-december-2026) are the appropriate before/after accuracy claims. Do not present synthetic route test results as verified journeys or measured dose improvements.

## Start the local integration

From the repository root using Python 3.12:

```bash
conda activate breathroute
set -a
source .env
set +a
# Optional, after generating or obtaining the approved local validation report
export AIR_VALIDATION_REPORT_PATH="$PWD/.local/air-feasibility/station_validation_v2.json"
python backend/local.py ingest
python backend/local.py
```

`AIR_VALIDATION_REPORT_PATH` is an optional path to a recorded, model-compatible validation report. It automatically attaches during ingestion, including scheduled live refreshes. Missing or incompatible configured reports give a snapshot warning and leave validation unavailable while usable pollution data can still be published. Report paths and all provider keys stay server-side.

Open `/v1/context?data_mode=live` to check the live snapshot, station markers and historical validation report. Use `data_mode=synthetic` with the existing synthetic compare fixture until the actual routing adapters are installed. The local freshness checks remain in force; refresh expired live snapshots before testing.

The local code-only ZIP exporter (`python backend/package_local.py`) now includes M1 Python modules, tests and this handoff. The extracted package passed all 98 tests using Python 3.12. The ZIP excludes the ignored `.env`, local databases, measured datasets and replay bundles.

## Member 2 — routing integration tasks

- Supply `backend/routing/provider.py` with `get_candidate_routes(start, end, mode)` and `backend/routing/rank.py` with `rank_candidates(routes, scores)`, using the [existing contracts](TEAM_HANDOFF.md#members-1-and-2--python-contract).
- Verify real permitted access profiles and a public Delhi trip. Start from the example coordinates `[77.21, 28.61]` to `[77.23, 28.62]` if the provider confirms navigability and usable alternatives. Keep the existing pilot bounds and 10 km route cap. Normalized segments must remain ordered, have positive `length_m`/`duration_s`, a midpoint and valid road class; segment totals must reconcile within 1% of route totals. Pollution coverage at individual samples must be respected, even if the candidate provider returns a path outside the service region.
- Provide actual candidate geometry and normalized segments with provider/profile, attribution and original retrieval timestamp for the replay. Use one real trip for initial integration before the larger benchmark. Record one-route or unavailable cases honestly.
- Rank minimum duration and minimum available dose separately. A null dose is unavailable, and quality can be limited. The reference interfaces are `air.exposure.score_route` and `air.model.estimate_pm25`. Same-mode breathing-rate assumptions come from the selected snapshot. Road multipliers are 1.

## Member 3 — backend, replay and deployment tasks

- The existing `api.adapters.fetch/score` imports now work. Configure `AIR_VALIDATION_REPORT_PATH` locally and package or provision the approved validation report for scheduled ingestion and deployment. The v2 report is compatible with the existing `/v1/context` response. A live refresh has been tested through the normal CLI with actual providers and automatic report attachment.
- A live snapshot can include monitoring sites outside `pilot_bounds`; route eligibility is still determined by the existing pilot bounds. Preserve the snapshot's `model_version`, hourly valid and observed timestamps, warnings and validation metadata. Current source readings may be substantially older than the retrieval time, so retain the freshness checks and original timestamps.
- **Measured-only replay integration needs a small validator change.** The prepared `.local/air-feasibility/recorded_snapshot_v2.json` has `data_mode=recorded`, actual retrieval completion `2026-12-18T16:44:06.465452Z`, `anchor_utc=2026-12-17T00:30:00Z`, a fixed measured `station_series` cohort and continuous `hourly_curve` through `2026-12-17T07:30:00Z`. The curve contains the measured cohort mean for coverage metadata; `provenance.hourly_curve_kind` is `recorded_monitor_mean` and forecast issuance is null. Actual model scoring uses the measured station fields. The current `api.service.validate_snapshot` rejects the historical retrieval delay, and `api.replays.validate` requires a non-null `forecast_issued_at_utc`. Allow retrospective retrieval for recorded observations, verify their valid times precede or equal retrieval, and allow null forecast issuance for measured-only replay with its measured series. Keep the existing live freshness and forecast-based replay checks. Preserve truthful timestamps instead of replacing them with the replay date.
- With M2's verified candidate geometry, construct the existing replay bundle with manifest, query, M1 snapshot, normalized routes and original route provenance. Set historical pollution date and actual geometry retrieval timestamp independently. Confirm the applicable redistribution terms before publishing a real replay artifact. Run the existing import/compare/context checks, then verify the scheduler and deployed endpoints. No cloud deployment has been verified by M1.

## Member 4 — frontend tasks

- Use real live `/v1/context` now, and the synthetic compare fixture until M2 is available. Continue reading the existing compare schema with one geometry set and eight departure options, and keep slider selection local.
- The `pilot_bounds` field controls eligible route inputs. Display the actual monitor coordinates, including the additional monitoring buffer sites if visible. Do not use the extent of all station coordinates to extend the allowed route-input region.
- The context `validation` object has historical `data_mode`, `model_version`, `units`, `time_range_utc`, `evaluated_at_utc`, `sample_count`, `station_count`, `mae_ug_m3`, `rmse_ug_m3`, `baselines` and successful `rows` with `observed`, `predicted`, `time_utc`, `quality` and nearest training-station distance. Display the v2 report and actual dates independently of the currently displayed live or recorded snapshot. Use the identity line for an observed-versus-predicted scatter plot. A null or absent report means validation is pending for that snapshot.
- Expose adequate/limited/unavailable as coverage indicators, including relevant notes. The estimated dose is expressed in µg and mean concentration in µg/m³; lower values between candidate routes describe estimated inhaled mass. Preserve null scores and a zero/no-change ranking. The validation is for station-level background concentration and should be labelled accordingly.
- A measured-only replay can have a null forecast issue timestamp. Display the historical observation period and retrieval provenance; keep the recorded/synthetic/live labels consistent with the actual dataset.

## Local M1 artifact locations and reproducibility

These files are generated from acquired data and stay in the ignored `.local/` directory, including source measurement records pending applicable redistribution review. They are available on this development machine; other members need an approved artifact transfer or authorized provider retrieval. Provider keys are personal credentials and should be configured separately by each responsible user.

| File under `.local/air-feasibility/` | Purpose |
| --- | --- |
| `integrated_live_snapshot_v2.json` | Actual normal ingestion snapshot with attached validation, subject to freshness expiry |
| `station_validation_v2.json` | Historical validation report for M3/M4 |
| `station_validation_v2_holdout_day.json` | Separate-date evaluation report used for accuracy comparisons |
| `recorded_replay_input_v2.json` | Normalized measured observations and source-request/capture provenance |
| `recorded_snapshot_v2.json` | Air-only replay snapshot for M2/M3 integration |

Regenerate the reports or measured-only snapshot from the local normalized dataset:

```bash
python -m backend.air.validate .local/air-feasibility/normalized_station_hours_v2.json \
  .local/air-feasibility/station_validation_v2.json \
  --omit-for-sensitivity 8118 2026-12-17T01:30:00Z

python -m backend.air.replay .local/air-feasibility/recorded_replay_input_v2.json \
  .local/air-feasibility/recorded_snapshot_v2.json \
  --start-utc 2026-12-17T00:30:00Z --end-utc 2026-12-17T07:30:00Z \
  --fetched-at-utc 2026-12-18T16:44:06.465452Z \
  --validation-report .local/air-feasibility/station_validation_v2.json
```

The retrieval timestamp in this example belongs to these exact archived source responses. Use the genuine capture time for a different dataset. The M1 replay command supplies the air snapshot only; M2 and M3 provide verified routes and the final manifest.

## Next joint checkpoint

1. M2 supplies the real modules and one verified normalized trip.
2. M3 checks the live compare API and implements measured-only replay metadata support.
3. M4 connects live context and validated compare responses and exercises unavailable/limited/one-route cases.
4. Run a joint real-route smoke test for all eight departures, then the predeclared route benchmark and recorded demo. Keep the held-out station accuracy metrics separate from the route estimates.
