# Member 1 integration handoff — idw-v2

Updated 19 December 2026 after the verified real ORS benchmark and M3 local integration with M4's updated frontend (`377ccff`). The service area remains `[77.17, 28.57, 77.26, 28.66]` in WGS84 longitude/latitude, with a 5 km monitoring buffer. All three local software layers are integrated. Cloud deployment and deployed frontend connectivity are the remaining checkpoints.

## Ready and verified

| Component | Status |
| --- | --- |
| `air.providers.fetch_snapshot()` | Real OpenAQ + Open-Meteo ingestion with colocated-site deduplication |
| `air.model.estimate_pm25()` | Spatial IDW plus live forecast and recorded station-hour interpolation |
| `air.exposure.score_route()` | Midpoint-time dose integration, weighted mean, distance and quality flags |
| Validation report | 244 evaluated station-hours with buffered monitoring, version `idw-v2` |
| Local `GET /v1/context` | HTTP 200 on Dec 19 with 15 aligned monitors, 96 forecast hours and the 244-sample historical validation report automatically attached |
| Integrated route scoring | The merged M2 normalizer and ranker plus M1 scorer produced 80/80 estimates on two saved real OSM foot-route trips, walk and run, across eight departures using the Dec 17 measured snapshot |
| Measured-only replay air snapshot | Dec 17, 06:00–13:00 IST; 17 complete monitor sites and 136 station-hours |
| Normal live route comparison | Actual ORS + live M1 snapshot, HTTP 200 for walk/run/cycle on Lodhi Garden → India Gate, 56/56 available scores, repeat run cache hit |
| Fixed real ORS benchmark | Ten public pairs, 29 routes, 232/232 available estimates, 7/80 minimum-dose route changes, maximum 0.85% modeled reduction, all limited |
| Measured replay API | Both recorded ORS bundles imported; catalog, context and compare HTTP 200, 48/48 estimates exactly reproduce M2 benchmark |
| Combined backend and frontend | 124 Python tests, 56 frontend tests, production Vite build and SAM build passed; deployment unverified |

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

Open `/v1/context?data_mode=live` to check the live snapshot, station markers and historical validation report. Configure an authorized ORS key on the server for a live route comparison. The synthetic fixture remains independently available. The local freshness checks remain in force; refresh expired live snapshots before testing.

The local code-only ZIP exporter (`python backend/package_local.py`) includes M1 and M2 Python modules, tests and this handoff. The extracted package passed the expanded suite using Python 3.12. The ZIP excludes the ignored `.env`, local databases, measured datasets and replay bundles.

## Member 2 — routing integration tasks

- Completed locally. The [actual ten-pair benchmark and data handoff](Member-2-Routing-README.md#real-ors-benchmark--19-dec) contain real ORS geometry retrieved on Dec 19, all eight departure scores from Dec 17 measured fields and 6/10 km/h timing sensitivity. Two ORS replay bundles are prepared. The primary `dec17-lodhi-india-run-ors` trip has three routes and the fastest estimated dose varies from 130.92 µg at 06:00 to 141.31 µg at 09:30 IST. The alternate `dec17-khan-safdarjung-run-ors` demonstrates a near tie. All observed estimated route reductions were under 1% and should be treated as similar under the UI's 2% display threshold. Normalized run routes now carry `run_speed_km_h` for M3 to forward. The following contract checks apply to deployment.
- The required `backend/routing/provider.py` and `backend/routing/rank.py` modules are merged and their tests pass. Verify the real ORS request in the intended deployment environment and provide the actual normalized route candidates using the [existing contracts](TEAM_HANDOFF.md#members-1-and-2--python-contract).
- Verify real permitted access profiles and a public Delhi trip. Start from the example coordinates `[77.21, 28.61]` to `[77.23, 28.62]` if the provider confirms navigability and usable alternatives. Keep the existing pilot bounds and 10 km route cap. Normalized segments must remain ordered, have positive `length_m`/`duration_s`, a midpoint and valid road class; segment totals must reconcile within 1% of route totals. Pollution coverage at individual samples must be respected, even if the candidate provider returns a path outside the service region.
- Provide actual candidate geometry and normalized segments with provider/profile, attribution and original retrieval timestamp for the replay. Use one real trip for initial integration before the larger benchmark. Record one-route or unavailable cases honestly.
- Rank minimum duration and minimum available dose separately. A null dose is unavailable, and quality can be limited. The reference interfaces are `air.exposure.score_route` and `air.model.estimate_pm25`. Same-mode breathing-rate assumptions come from the selected snapshot. Road multipliers are 1.

## Member 3 — backend, replay and deployment tasks

Local replay validation and import, browser-compatible headers, actual running pace, coverage and package support are complete. The following notes record the integration requirements and remaining deployment work.

- The existing `api.adapters.fetch/score/candidates/rank` imports now work. Configure `AIR_VALIDATION_REPORT_PATH` locally and package or provision the approved validation report for scheduled ingestion and deployment. The v2 report is compatible with the existing `/v1/context` response. A live refresh has been tested through the normal CLI with actual providers and automatic report attachment. Set server-side ORS credentials for real comparisons and expose the actual M2 run-speed assumption in the compare response.
- A live snapshot can include monitoring sites outside `pilot_bounds`; route eligibility is still determined by the existing pilot bounds. Preserve the snapshot's `model_version`, hourly valid and observed timestamps, warnings and validation metadata. Current source readings may be substantially older than the retrieval time, so retain the freshness checks and original timestamps.
- On 20 December, M1 added an on-demand OpenAQ hourly aggregation fallback in `air.providers.fetch_snapshot()`. M3 should rebuild the ingestion Lambda with the updated source. The existing adapter and snapshot contract are unchanged, with an additional `provenance.station_hour_endpoint` field and a warning when fallback is used. Verify one successful cloud refresh before enabling the hourly schedule. The fallback may query eligible sensors twice, so coordinate live tests against the shared OpenAQ key and monitor refresh duration and provider quota errors.
- As of 20 December, 12:48 IST, the fallback, hourly schedule and public live API have been verified in AWS. The deployed `ValidationReportPath` is `fixtures/validation/station_validation_summary_v2.json`. Keep the versioned aggregate summary in every future SAM build. Live context exposes 244 station-hour folds, 8 held-out stations, MAE 34.37 and RMSE 45.86 µg/m³, with the original evaluation period and source attribution. The detailed report and replay observations remain local pending confirmed reuse terms.
- **Measured-only replay integration is implemented.** The prepared `.local/air-feasibility/recorded_snapshot_v2.json` has `data_mode=recorded`, actual retrieval completion `2026-12-18T16:44:06.465452Z`, `anchor_utc=2026-12-17T00:30:00Z`, a fixed measured `station_series` cohort and continuous `hourly_curve` through `2026-12-17T07:30:00Z`. The curve contains the measured cohort mean for coverage metadata; `provenance.hourly_curve_kind` is `recorded_monitor_mean` and forecast issuance is null. Actual model scoring uses the measured station fields. The validator now checks the fixed cohort, intervals, original retrieval times, null forecast issuance and measured means. Both real ORS bundles were imported locally and their API options exactly reproduce M2's results.
- M2 has constructed two actual replay bundles under `.local/air-feasibility/`: `m2_recorded_ors_lodhi_india_run.json` and `m2_recorded_ors_khan_safdarjung_run.json`. They contain manifest, query, M1 snapshot, normalized routes and genuine ORS retrieval provenance. Historical pollution date and route retrieval timestamp are independent. Confirm applicable redistribution terms before publishing a real replay artifact. Run the existing import/compare/context checks, then verify the scheduler and deployed endpoints. No cloud deployment has been verified by M1.

## Member 4 — frontend tasks

- M4's updated frontend selects a supported morning with departures at or after the anchor and sufficient forecast coverage, and passes a recorded `replay_id` from a share link. M3 enforces the same live anchor constraint and provides the saved endpoints and mode in context. Use the existing compare schema with one geometry set and eight departure options. Keep slider selection local. Connect the deployed API URL after AWS deployment.
- The `pilot_bounds` field controls eligible route inputs. Display the actual monitor coordinates, including the additional monitoring buffer sites if visible. Do not use the extent of all station coordinates to extend the allowed route-input region.
- The context `validation` object has historical `data_mode`, `model_version`, `units`, `time_range_utc`, `evaluated_at_utc`, `sample_count`, `station_count`, `mae_ug_m3`, `rmse_ug_m3`, `baselines` and successful `rows` with `observed`, `predicted`, `time_utc`, `quality` and nearest training-station distance. Display the v2 report and actual dates independently of the currently displayed live or recorded snapshot. The full v2 MAE/RMSE are 34.37/45.86 µg/m³ across 244 held-out station-hours. Display those units and sample count; MAE divided by the mean observed concentration is a normalized error statistic, and does not establish that individual predictions are usually within that percentage. A null or absent report means validation is pending for that snapshot.
- Expose adequate/limited/unavailable as coverage indicators, including relevant notes. M1's adequate geometry policy requires at least three aligned sites within 5 km, nearest site at most 3 km away, and surrounding-station geometry; limited can arise from two local sites, larger nearest distance, extrapolation or unmatched recorded-hour sites. Any limited segment makes the route limited; any unavailable required segment makes dose unavailable. Label comparison percentages as changes in estimated inhaled PM2.5 mass. Show hourly PM2.5 in its actual units; CPCB's official PM2.5 AQI sub-index uses a 24-hour average ([CPCB methodology](https://www.airquality.cpcb.gov.in/ccr_docs/How_AQI_Calculated.pdf#page=1)), so hourly concentration bands need explicit illustrative labelling. Preserve null scores and a zero/no-change ranking. The validation is for station-level background concentration.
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
| `latest_team_live_snapshot.json` | Dec 19 fresh snapshot captured after the team merge, with validation attached |
| `merged_team_offline_route_check.json` | Actual saved OSM path evaluation using merged routing code and measured Dec 17 pollution |
| `plots/station_validation_v2.png` | Current v2 observed-versus-predicted and same-fold baseline figure |
| `m1-team-handoff-2026-12-19.zip` | Verified local handoff containing the requested replay and validation JSON, chart, provenance instructions and SHA256 checksums |

The replay snapshot's embedded validation report equals the standalone `station_validation_v2.json`. The archive was checked against the original files and scanned for local provider credential values. Transfer it through the team's approved data-sharing channel, subject to the applicable original-provider terms. The current report's adequate and limited coverage groups have MAE 34.98 and 33.47 µg/m³ respectively; these labels describe spatial support and have no calibrated individual error guarantee.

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

1. M2's actual ORS verification, fixed ten-pair benchmark and measured route pairing are complete locally.
2. M3's local API and SAM build are verified. Configure deployment permissions, deploy, verify ingestion and API, and confirm approved report/replay artifacts before cloud packaging.
3. M4 has fixed live departure/replay selection and scientific labels. Connect the deployed URL and exercise the integrated site in a browser.
4. M1 + M2's fixed ten-pair benchmark and primary recorded demo are ready. M1 verifies final API output and scientific labels after integration. Keep the held-out station accuracy metrics separate from the route estimates.
