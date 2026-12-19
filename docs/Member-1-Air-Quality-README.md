# Member 1 — Air Quality, Exposure Modelling & Validation
**Suggested owner: Vaithish | Folder: backend/air/ | Branch: feat/air**
Read the shared BreathRoute README first; its JSON contracts are authoritative.

## Mission
Turn sparse measurements and regional hourly forecasts into honest, reproducible pollution estimates and route dose scores. Own the mathematical core, not the website or routing provider. Learn spatial interpolation, temporal modelling, uncertainty communication and experimental validation.

## Deliverables
- `providers.py`: OpenAQ and Open-Meteo adapters, normalized records.
- `model.py`: IDW, hourly lookup/interpolation, coverage/freshness flags.
- `exposure.py`: `score_route(route, departure_utc, mode, snapshot)`.
- `validate.py`: leave-one-station-out evaluation, report JSON and sensitivity runs.
- `fixtures/`: hand over synthetic test and recorded real snapshots with provenance to M3.
- Unit tests and concise model documentation: equations, inputs, limitations, actual metrics.

## Step-by-step
### 1. Data feasibility (first 90 minutes)
1. Get an OpenAQ key. List Delhi locations around the agreed pilot bounds and find stationary PM2.5 sensors. Fetch measurement timestamps, coordinates and units; filter to µg/m³. A latest value may not be newly ingested. Use source measurement time, not collection time.
2. Obtain a set of at least 3 reasonably recent stations for the chosen zone (aim 5+). Log counts and ages, reject null/negative values and clearly stale observations (initial freshness threshold 3 hours, tunable). Avoid mixing very different observation times in one spatial field; pick an aligned reference hour and clearly expose age.
3. Fetch hourly `pm2_5` from Open-Meteo Air Quality API for pilot centroid; check coverage for 06:00–09:30 plus longest route. Request UTC or parse timezone explicitly; Delhi has IST offset +05:30. Do **not** assume global forecast grid can resolve local streets.
4. Capture a real snapshot now and an hourly historical replay if available. Preserve provider/units/timestamp, retrieval metadata and licence. If data insufficient, immediately tell M2/M3/M4; demo with explicitly labelled fixture, never fake a Delhi reading.

Use [OpenAQ](https://docs.openaq.org/api) / [locations](https://docs.openaq.org/resources/locations) / [measurements](https://docs.openaq.org/resources/measurements), [Open-Meteo hourly air quality](https://open-meteo.com/en/docs/air-quality-api). M3 owns credentials and scheduling in production; you own pure fetch/parse functions and testable model.

Live ingestion first requests OpenAQ's precomputed hourly averages. If no valid aligned cohort exists, it tries hourly aggregation directly from upstream measurements through `/measurements/hourly`. This uses the same three-hour age limit, 75% minimum hourly completeness, flag checks, station deduplication and forecast anchoring. Track the aggregation source in the snapshot and keep the original measurement interval. Both endpoints must be treated as potentially unavailable.

### 2. Spatial background model
For point x and nearby station values Ci, use distance in metres (Haversine or local projected metric):

```text
wi = 1 / max(di, epsilon)^p
C_base(x) = sum(wi * Ci) / sum(wi)
p = 2 initially; epsilon > 0 (near-zero protection)
```
At an exact selected station location return its valid observation. The current `idw-v2` configuration discovers monitors within a 5 km buffer around the route pilot and keeps one reading per site within 1 m by hourly coverage and stable sensor ID. Use up to five distinct valid aligned stations within 5 km of each point, with p=2. Return nearest station distance, sample count, quality flag. Provide meaningful warnings when fewer than 3 aligned stations, observations stale, outside coverage, or extrapolating; reject when coverage unusable. Do not show “95% confidence” from arbitrary weights.

### 3. Temporal model
For live forecasts anchored at observation time t0, start with a simple regional temporal factor:
```text
C(x,t) ≈ C_base(x,t0) * CAMS_PM25(t) / CAMS_PM25(t0)
```
Only divide when denominator positive, available and aligned; interpolate hourly values for within-hour timestamps. No unbounded extrapolation. If ratio is unavailable, either label constant snapshot comparison (disable temporal slider) or report unavailable. For recorded replay, prefer IDW over actual hourly station measurements for each valid hour; interpolate adjacent hourly fields when complete and disclose missing times. Clearly distinguish measured observations, forecasts and replay.

Important: a uniform multiplier may never flip route ranking. Don't force it. Different temporal exposure across route duration or genuinely changing spatial station readings can cause change. Compare departure dose in any case.

### 4. Road factor — optional, not ground truth
M2 supplies major/road/street/path/unknown. Baseline factor = 1 for all. Test a small explicitly illustrative factor set, e.g. major 1.10, road 1.05, street/path/unknown 1.0, not a calibrated emissions estimate. Do not infer a park from a footpath tag. Report results with and without factors and flag rankings that depend on them. If unstable, show “ranking sensitive to road assumptions”; never validate road factor using station-only interpolation errors.

### 5. Dose integration
For segments, compute arrival midpoint time from cumulative duration:
```text
t_i = departure + elapsed_before_i + duration_i / 2
D_i (µg) = C_i (µg/m³) * (rate_L_min / 1000) * (duration_s / 60)
D_route = sum(D_i)
mean_C = sum(C_i * duration_s) / sum(duration_s)
```
Define illustrative configurable mode rates, e.g. walk 20, run 50, cycle 40 L/min as **prototype assumptions**, not measured personal breathing or medical thresholds. Publish value in API. For 100 µg/m³, 20 L/min, 60s, expected D=2 µg. Same-mode comparison cancels constant rate; don't claim cross-person dose precision. Missing segment coverage means unavailable score (or documented partial coverage, never silently zero). Report mean/min-nearest and worst-distance metrics per shared contract; never substitute stale data as live.
M2 provides normalized segments; M3 calls your function across route × departure options and returns rankings; coordinate if M2 owns ranking helper.

### 6. Validation and evidence
For each aligned hour, hold out each eligible station; predict using only remaining stations at held-out coordinates; record measured and predicted PM2.5, error, nearest training station distance. Report MAE, RMSE, station count, station-hour count, timestamps, method. Compare IDW against a simple mean or nearest-station baseline, with the same folds. Exclude insufficient folds with explanation. Do not tune on all held-out examples and then claim independent test. Plot observed vs predicted and MAE/RMSE; send JSON to M4. This is station-level background validation, not street truth. Time permitting report sensitivity to p and road factors, percentage route-rank changes, coverage.
Example report keys (agree with M3/M4): method, sample_count, station_count, mae_ug_m3, rmse_ug_m3, baseline_mae_ug_m3, rows [{station_id,time_utc,observed,predicted}]. Null unavailable metrics. The current evaluator holds out in-pilot sites and excludes other IDs within 1 m of the target. Buffer monitors contribute training observations. Compare configurations on matched successful folds and keep the Dec 16 separate-date evaluation fixed. See the shared README and [progress log](Member-1-Progress.md) for verified results.

## Acceptance and tests
- [ ] Unit conversion test above; duration weighting and timestamp-crossing hour test.
- [ ] IDW agrees with identical station values and exact station case; empty/stale inputs fail gracefully.
- [ ] Temporal lookup works at endpoints and between hours; denominator zero fails gracefully.
- [ ] Station held out cannot enter its own prediction; metrics computed from recorded rows.
- [ ] Same route on same snapshot returns same score; no artificial route flip.
- [ ] Return typed quality fields and warnings, assumptions and model version.
- [ ] Raw real inputs saved/attributed and replay reproducible; synthetic data explicitly marked.
- [ ] No exact street-level/health claims, and actual metrics only.

## Coordination and milestones
Fri 90 min: report station count, timestamps, curve feasibility to all. Fri 8 PM: ready fixture + IDW interface; M3 can ingest, M2 can test. Fri 11 PM: dose function integrated against normalized routes. Sat noon: real replay + validation chart data. Sat 6 PM: sensitivity and model writeup, benchmark with M2. Sun: explain one technical insight in demo.
**Learning target:** explain IDW versus nearest station, coarse forecast bias anchoring, numerical integration, MAE/RMSE and why cross-validation is NOT proof of street-level accuracy.
