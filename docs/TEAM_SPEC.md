# Smogless team specification (originally BreathRoute)

> The internal build contract the four of us wrote and worked from during the sprint. For the project overview, see the [main README](../README.md).

## BreathRoute — Cleaner Air on Your Winter Run
## Shared project specification | Winter Hacks | 4 members

**Try BreathRoute:** [Live Delhi route planner](https://smogless.amplify.app/?data=live) · [Bundled synthetic demonstration](https://smogless.amplify.app/?data=synthetic&bundled=1&start=india-gate&end=lodhi-garden&mode=run) · [Demo and evaluation guide](DEMO.md).

**Sprint:** Friday 18 Dec – Sunday 20 Dec 2026 (IST). Target submission Sunday 8 PM IST, ahead of the stated midnight deadline. Confirm official deadline and submission requirements.
**Team agreement:** Assign actual names to Member 1–4 before coding. Python for scoring/backend, React + TypeScript for frontend. Use languages everyone can ship with; no new Go runtime or custom graph solver required.

## Local development setup

### Local API demo

Run `python3 backend/local.py` from the repository root and open [the console](http://127.0.0.1:8080/). Use Python 3.12 (3.10 minimum; on 3.9 only the synthetic demo runs). The synthetic demo requires no credentials. The backend uses Smogless as its working name.

See the [backend guide](../backend/README.md), [team handoff](TEAM_HANDOFF.md) and [integration runbook](../BACKEND.md) for examples, test commands and live integration requirements.

For the current `idw-v2` integration status and the concrete tasks for members 2–4, see [Member 1 integration handoff](Member-1-Integration-Handoff.md).

### Python backend (M1–M3)

Install [Miniconda](https://www.anaconda.com/docs/getting-started/miniconda/install) and open a terminal at the repository root. Use Python 3.12, which matches the current Lambda template and the verified local backend environment.

```bash
conda create -n breathroute python=3.12 -y
conda activate breathroute
python -m pip install -r backend/requirements.txt
python --version
```

The air-quality and local API modules use the Python standard library. For notebook exploration and plotting, optionally install `requests numpy pandas matplotlib pytest` in the Conda environment. Run the backend unit tests with `(cd backend && python -m unittest discover -s tests)`.

Activate the environment with `conda activate breathroute` whenever you open a new terminal.

### API credentials

Register for an [OpenAQ API key](https://explore.openaq.org/register) (M1) and an [openrouteservice API key via HeiGIT](https://account.heigit.org/) (M2). Create a local `.env` file if it does not already exist.

```bash
cp -n .env.example .env
chmod 600 .env
```

Edit `.env` and fill in your own key values. Leave unused keys empty. Use shell-compatible assignments with no spaces around `=` and quote values if needed. The file is ignored by Git. Load it into your active Bash terminal before running backend code.

```bash
set -a
source .env
set +a
```

Verify the OpenAQ key is available without displaying it.

```bash
python -c 'import os; print("OpenAQ key configured:", bool(os.getenv("OPENAQ_API_KEY")))'
```

Environment variables are scoped to the terminal session and its child processes. Keep keys outside Git and frontend configuration. M3 configures production credentials through the approved AWS environment or secret store. The public Open-Meteo endpoint used in the initial feasibility test requires no key.

### Live air-quality ingestion

With the OpenAQ key loaded, refresh the local cache from the repository root using `python backend/local.py ingest`. If the generated v2 validation report is available on your machine, first set `AIR_VALIDATION_REPORT_PATH` to its path, for example `export AIR_VALIDATION_REPORT_PATH="$PWD/.local/air-feasibility/station_validation_v2.json"`. The provider automatically attaches a compatible historical report to each refresh. Start the local API with `python backend/local.py` and request [live station context](http://127.0.0.1:8080/v1/context?data_mode=live). This verifies the local monitoring, forecast and optional validation snapshot. Real route comparisons depend on M2's routing provider and ranking module.

OpenAQ's precomputed hourly aggregates can lag behind its source measurements. If they cannot provide three distinct monitoring sites at a common completed hour within the last three hours, live ingestion requests the equivalent on-demand hourly aggregates (`/sensors/{id}/measurements/hourly`). Both paths require at least 75% hourly coverage, valid PM2.5 units and unflagged readings. Each snapshot uses a single aggregation source, records the selected endpoint and preserves original observation timestamps. If both paths lack adequate recent coverage, ingestion fails and the API continues to enforce snapshot expiry. See the [OpenAQ measurement documentation](https://docs.openaq.org/resources/measurements). Schedule refreshes centrally and observe the [OpenAQ rate limits](https://docs.openaq.org/using-the-api/rate-limits), since fallback may require a second request per eligible sensor.

For public deployment, the validation CLI supports `--summary-output backend/fixtures/validation/station_validation_summary_v2.json`. This exports aggregate historical station-holdout metrics with attribution and the evaluation period, while preserving individual observation and prediction rows in the full local report. See the [AWS runbook](../BACKEND.md#personal-account-scoped-deployment-mumbai) for the `ValidationReportPath` setting.

### Frontend and AWS

Use Node.js 22.12 or newer. From `frontend/`, run `npm ci`, then `npm run dev` for the bundled synthetic demo, or `VITE_API_BASE_URL=http://127.0.0.1:8080 npm run dev` to use the local API. See the [frontend guide](../frontend/README.md) and [AWS deployment runbook](../BACKEND.md). GitHub pushes to `main` trigger Amplify's frontend build; backend changes are deployed separately with SAM to the `smogless-demo` stack in Mumbai (`ap-south-1`).

## 1. Product and scope

Arjun is a 6 AM runner in Delhi. Which route and departure time would result in a lower estimated inhaled PM2.5 mass, without an excessive detour? BreathRoute compares legal walking/running/cycling candidate routes over one compact Delhi pilot zone. It does not claim a medically safe route, exact street-level concentrations or a globally optimal path.

**Engineering innovation:** Existing routing provides valid alternatives; our engine independently estimates, integrates and ranks exposure along each path at segment-specific arrival times. The departure slider uses hourly pollution data. We show trade-offs, provenance, station coverage and held-out station error. This is a recommender over candidates, not a new Dijkstra implementation.

### In-scope, ordered by priority
| ID | Feature | Definition of done | Owner |
|---|---|---|---|
| F1 | PM2.5 station data + hourly curve | Valid coordinates, units, timestamps, source and cached snapshots; historical replay preset | M1 + M3 |
| F2 | Legal route alternatives | 2–3 distinct alternatives when provider returns them; target up to 3, graceful 1-route fallback; walk/run profiles and cycle if tested | M2 |
| F3 | Segment exposure and comparison | Fastest and minimum estimated dose among candidates; time-aware integration; route distance, duration, dose, time delta and percentage difference | M1 + M2 |
| F4 | User map and inputs | Click/pick start and end, select mode, draw routes and station/estimated background layer; clear legend | M4 |
| F5 | Departure and arrival planning | Choose a live forecast-covered date and start time, compare eight half-hour departures, and select an arrival deadline from the returned scores | M2 + M3 + M4 |
| F6 | Trust and validation | Timestamp, provenance, nearest usable station distance, assumptions, stale/missing data warnings, honest MAE/RMSE chart | M1 + M4 |
| F7 | Working AWS deployment | Scheduled ingestion Lambda, scoring API on Lambda + API Gateway, DynamoDB cache, Amplify-hosted React UI, logs | M3 |
| F8 | Replay and evaluation | Recorded actual readings/routes, transparent replay time, comparison on a predefined ≥10 route-pair benchmark if feasible | All |
| F9 | Polish and submission | Public repo, installation instructions, architecture, assumptions/results, 3-minute demo, AI use disclosure if required | All; M4 leads demo |
| Optional | Voice summary via Bedrock/Polly, extra weather variables, geocoding, animated raster | Only after F1–F9 pass | Unassigned |

**Cut now:** login, notifications, custom router, full Delhi coverage, turn-by-turn navigation, nationwide deployment, deep learning, paid APIs. Don't add voice until integrated core is working.

## 2. Ownership and learning
| Member | Role | Owns | Primary learning |
|---|---|---|---|
| 1 (suggested Vaithish) | Air-quality science & scoring | Ingestion adapters, IDW, temporal PM model, uncertainty, validation, dose function | Geospatial estimation, numerical integration, ML evaluation |
| 2 | Route engineering | ORS adapter, valid mode profiles, road-class mapping, segments, candidate reranking, route tests | Spatial APIs, geometry, algorithmic trade-offs |
| 3 | Backend & cloud integration | HTTP API, cache, scheduler, deployment, observability, integration tests | Serverless systems, IAM, idempotency, API design |
| 4 | Frontend & product/demo | React/MapLibre, inputs, slider, routes/cards/trust UI, demo capture | Interactive maps, async state, data visualization, user-centric design |

Read your own README **and** this shared contract. M1 and M2 write plain Python modules; M3 calls them directly in the scoring Lambda, not via redundant microservices. M4 can work against JSON fixtures on day one.

## 3. Proposed repository
```
breathroute/
  README.md
  docs/                  # four member READMEs; assumptions and validation
  backend/
    air/                 # M1: providers, model, validation, exposure
    routing/             # M2: providers, segments, candidate ranking
    api/                 # M3: Lambda/API handlers, orchestration
    fixtures/            # shared synthetic fixture and recorded replay manifest
    tests/
    requirements.txt
  frontend/              # M4: React app, map, API client
  infra/                 # M3: deployment/config scripts; no credentials
  .env.example
  .gitignore
```
Commit small PRs, use branches feat/air, feat/routing, feat/cloud, feat/ui. No secret keys, exact home addresses, paid quotas or private data in Git. One person reviews each PR; integrate continually. Freeze schema on Friday; log changes in this README and notify all.

## 4. Architecture and flow
```mermaid
flowchart LR
  Git[GitHub main] --> Hosting[AWS Amplify Hosting]
  Hosting --> F[React and MapLibre browser]
  F <-->|HTTPS JSON| G[Amazon API Gateway]
  G <--> A[Scoring Lambda]
  E[Amazon EventBridge Scheduler] -->|Hourly| I[Ingestion Lambda]
  O[OpenAQ station hours] --> I
  W[Open-Meteo CAMS forecasts] --> I
  V[Aggregate validation report] --> I
  I --> D[(Amazon DynamoDB snapshots and cache)]
  D <--> A
  R[ORS directions] <--> A
  L[Amazon Location Service Places] <--> A
  I --> CW[Amazon CloudWatch logs]
  A --> CW
  Demo[Bundled synthetic comparison fixtures] --> F
```
Ingest once per chosen refresh interval (e.g., 60 min); scoring uses cached snapshots, never fetches air data for every slider tick. Router requests happen only when start/end/mode change. Each route query returns scores at **all departure options** in one payload; the slider switches locally. M3 caches candidates keyed by endpoints/profile/adapter version. TTL or explicit timestamp handles staleness; use a cache/storage design that does not exceed DynamoDB item limits (split snapshots or use S3 if necessary). No browser API keys.

### Current air-quality model (`idw-v2`, 18 December 2026)

The service region is central Delhi, `[77.17, 28.57, 77.26, 28.66]`. Station discovery includes a 5 km buffer around that rectangle. Observations at colocated monitor sites within 1 m contribute one spatial vote, selected by hourly completeness and sensor ID. The spatial model uses inverse-square weights, up to five aligned sites within 5 km of the query. Temporal modelling uses the regional CAMS ratio or consecutive measured fields for recorded replay. Route scoring integrates modelled concentration over segment arrival times.

Both configurations were evaluated on identical, held-out in-pilot station-hour folds. The buffered network also passed a separate historical-date comparison with the configuration fixed in advance.

| Validation period | Matched folds | Original MAE | Buffered MAE | Original RMSE | Buffered RMSE |
|---|---:|---:|---:|---:|---:|
| 17–18 Dec 2026 | 243 | 37.30 | 34.51 | 52.05 | 45.95 |
| 16 Dec 2026, unused evaluation date | 163 | 34.26 | 31.46 | 47.61 | 41.43 |

All errors are in µg/m³ and measure station-level spatial interpolation. The Dec 16 matched comparison gives 8.2% lower MAE and 13.0% lower RMSE. The upgraded model also increased adequate-coverage folds from 54 to 95 on that date. The separate-date test reused the same monitor locations; forecast and route-dose accuracy remain to be evaluated independently. See [Member 1 progress](Member-1-Progress.md) for provenance, exclusions and reproducibility commands.

The upgraded live ingestion and local `GET /v1/context` were verified on 18 December using 17 distinct aligned monitors (5 inside the pilot, 12 in the buffer), 96 hourly regional values and the updated validation report. On an 81 × 81 grid at that same reference hour, adequate geometric coverage rose from 12.9% with the five in-pilot monitors to 43.2% with the full network, and unavailable coverage fell from 10.3% to 1.1%. The public AWS deployment now returns the aggregate historical holdout results (244 successful folds, 8 held-out stations, MAE 34.37 and RMSE 45.86 µg/m³). The benchmark evidence and detailed captured datasets remain in the ignored local data directory. Recorded replay works locally, with public redistribution pending confirmed provider terms. See the [demo and evaluation guide](DEMO.md) for live API checks, the reproducible arrival-deadline example and the fallback plan.

## 5. Shared contracts (freeze before parallel development)
Coordinates in GeoJSON **[longitude, latitude]**, WGS84. Internal times ISO 8601 UTC, hourly valid times (not fetch time); display IST. Distances in m, durations in s, PM2.5 in µg/m³, breathing rate in L/min, dose in µg. Null means unavailable, never zero pollution.

### M1 → M3: snapshot and estimation functions
JSON snapshot example (all numeric example values below are **synthetic**, not Delhi measurements):
```json
{
  "snapshot_id": "fixture-001",
  "data_mode": "synthetic",
  "anchor_utc": "2026-12-18T00:30:00Z",
  "fetched_at_utc": "2026-12-18T00:40:00Z",
  "stations": [
    {"station_id":"s1","name":"Example Station","lon":77.215,"lat":28.61,
     "pm25_ug_m3":125,"observed_at_utc":"2026-12-18T00:30:00Z"}
  ],
  "hourly_curve": [
    {"time_utc":"2026-12-18T00:30:00Z","pm25_ug_m3":120},
    {"time_utc":"2026-12-18T01:30:00Z","pm25_ug_m3":110}
  ],
  "sources":["OpenAQ","Open-Meteo CAMS"],
  "model_version":"idw-v2"
}
```
Actual snapshot must include usable readings for multiple stations and curve covering **latest departure + longest duration**. Replay may contain an additional hourly station-series dataset; define lookup by station ID + time, with counts and missing hours. Exactly one of live, recorded, synthetic. Record raw source URL/request params excluding keys, provider, original timestamps and applicable data attribution in manifest.

`stations` can include valid monitors outside the route service bounds, within the monitoring buffer. `provenance` exposes `pilot_bounds`, `monitor_bounds` (discovery rectangle), `monitor_buffer_m`, `colocated_distance_m`, `station_count_inside_pilot`, `aligned_reading_count` and `duplicate_readings_removed`. The context API's `pilot_bounds` remains the client route boundary; use monitor coordinates for interpolation and station markers.

The M1 measured-replay extension is an optional `station_series` array in a recorded snapshot. Each row uses the station fields above, plus `interval_start_utc` and `coverage_pct` from the normalized hourly observation. Its key is `(station_id, observed_at_utc)`, where `observed_at_utc` is the end of the actual hourly measurement interval. At intermediate times the model interpolates the two consecutive hourly fields using their common stations and reports any exclusions. If a required hour or usable station coverage is missing, the estimate is unavailable.

M1 implements `estimate_pm25(lon, lat, at_utc, road_class, snapshot)` → object containing `pm25_ug_m3`, `nearest_station_m`, `station_count`, `quality` (adequate/limited/unavailable), `notes`. M1 implements `score_route(route, departure_utc, mode, snapshot)` → score fields below. M2 supplies normalized route segments. If a forecast time or station coverage is invalid, return unavailable, not invented estimates.

Route scoring samples each ordered segment at its estimated midpoint arrival time. The route fields `nearest_station_m` and `max_nearest_station_m` represent the minimum and maximum nearest-monitor distances across those samples; both are null if a sample's distance is unknown. Mean concentration is duration-weighted. Any unavailable segment makes the whole dose and mean concentration unavailable; any limited segment makes an otherwise available route score limited.

### M2 → M3/M1: candidate route interface
```json
{
  "route_id":"r1",
  "geometry":{"type":"LineString","coordinates":[[77.210,28.610],[77.211,28.611]]},
  "distance_m":150,
  "duration_s":120,
  "segments":[{"midpoint":[77.2105,28.6105],"length_m":150,"duration_s":120,"road_class":"street"}]
}
```
`get_candidate_routes(start, end, mode)` → array of normalized routes. Road class enumeration: major, road, street, path, unknown. Run uses a walking-access profile with explicit assumed running speed; walk and cycle use mode-specific durations. Preserve attribution and coordinate order; segment lengths/durations sum to route totals within tolerance.

### M3 → M4: HTTP API
`POST /v1/compare`
```json
{
  "start":[77.210,28.610],
  "end":[77.230,28.620],
  "mode":"run",
  "date_local":"2026-12-18",
  "data_mode":"recorded",
  "replay_id":"demo-day-01"
}
```
Modes: walk, run, cycle; date/replay selection constrained to available snapshot coverage. Backend validates pilot bbox and path length, rejects same start/end and unsupported dates. Use predetermined pilot zone and demo route by Friday. Request/reply example abbreviated to one option; actual payload includes all valid departure options.

```json
{
  "request_id":"req-1",
  "snapshot_id":"fixture-001",
  "data_mode":"synthetic",
  "anchor_utc":"2026-12-18T00:30:00Z",
  "generated_at_utc":"2026-12-18T00:41:00Z",
  "model_version":"idw-v2",
  "routes":[{"route_id":"r1","geometry":{"type":"LineString","coordinates":[[77.210,28.610],[77.211,28.611]]},"distance_m":150,"duration_s":120}],
  "options":[{
    "departure_utc":"2026-12-18T00:30:00Z",
    "scores":[{"route_id":"r1","dose_ug":12.5,"mean_pm25_ug_m3":125,
               "nearest_station_m":1200,"max_nearest_station_m":1500,
               "quality":"limited","notes":["Illustrative breathing rate"]}],
    "fastest_route_id":"r1",
    "lowest_dose_route_id":"r1"
  }],
  "assumptions":{"breathing_rate_l_min":50,"road_factors_version":"none"},
  "warnings":["Synthetic example only; not a safe-air guarantee"]
}
```
Fastest = minimum duration; lowest dose = minimum available estimate among candidates. Report detour as lowest.duration_s − fastest.duration_s and reduction = 100×(fastest.dose − lowest.dose)/fastest.dose when baseline > 0 and both available. If estimates unavailable, no recommendation; if one candidate, don't manufacture improvement. Prefer an explicit no-meaningful-difference state over false precision.

`GET /v1/context?data_mode=live|recorded&replay_id=...` → snapshot metadata, pilot bounds, station coordinates/observations; optional precomputed grid points per time slot; validation report object with sample count, MAE/RMSE, method, units, and held-out observations/predictions. M4 may render a station-point interpolation visualization only if M1 supplies model estimates. Show stations alone if grid isn't ready. 

M1 generates the measured-hour validation report with `python -m backend.air.validate INPUT.json REPORT.json` from the repository root. Attach the completed report as `snapshot.validation` before publishing a new immutable snapshot. It contains `method`, `data_mode`, `units`, `sample_count`, `station_count`, `mae_ug_m3`, `rmse_ug_m3`, `baseline_mae_ug_m3`, `baselines`, `prediction_coverage_pct`, `time_range_utc`, `evaluated_at_utc`, `quality_counts`, and successful `rows` with `station_id`, `time_utc`, `observed`, `predicted` and nearest training-station distance. `excluded_count` and `excluded_rows` describe unavailable holdouts. Holdout targets are inside the pilot; the buffer observations are available only as additional training sites. The report also exposes `outside_pilot_station_hour_count` and `colocated_station_hours_removed` for the training dataset. Metrics are null when no folds can be evaluated. Report timestamps and data mode refer to the validation dataset, independently of the currently displayed snapshot.

Errors: 400 invalid request, 422 unsupported area/mode/coverage, 429 provider quota, 502 upstream failure, 503 no usable snapshot; JSON `{"error":{"code":"...","message":"..."},"request_id":"..."}`. Recorded data is selectable, never silently labelled live.

**Arrival deadline planning.** Set `include_arrival_plans: true` in the compare request to receive `arrival_plans`, a set of 15-minute deadlines spanning the departure window through the latest possible arrival rounded up to a quarter-hour. For every deadline, the backend evaluates all existing route/departure scores, rejects arrivals after the deadline, and minimizes estimated dose across usable feasible combinations. The response includes the recommended departure, route, estimated arrival, dose and comparison with the latest scored departure. A missing recommendation carries a reason. The frontend changes the deadline and applies the selected route/time using this existing response, with no extra provider or backend requests. Arrival times use the estimated route durations; road traffic and real-world delays can change them.

## 6. Scientific guardrails

**Delhi Smog Clock.** The optional Air map control displays a 12 × 12 grid of modelled background concentrations in the central Delhi pilot. Its reference field is estimated using the same IDW model as route scoring; later hours multiply that field by the captured CAMS ratio. The timeline reports the mean over supported cells, and the map uses fainter fills for limited coverage and blank cells for unavailable estimates. The grid spacing is a display resolution; street-level accuracy remains unvalidated. All hours are returned with the context response, so exploring time does not fetch additional provider data.

**Running companion.** A compact drawer explains the selected trip, the lowest estimated dose in the scored window, the next departure on the same route, the regional air outlook, and historical model validation. Users can apply a suggested route/departure, start a 3 km or 5 km mystery run, and listen to the existing English/Hindi Amazon Polly air briefing. The answers are computed from the current API results, without generative Bedrock inference. Application controls retain responsibility for choosing a feasible arrival deadline.

**Historical forecast scorecard (20 December).** The captured Dec 19 forecast was compared against five subsequently available completed hourly measurements per station on Dec 20, from 06:00 through 10:00 IST. All 80/80 station-hour pairs across 16 sites were matched. The CAMS-ratio temporal model had MAE 64.76 and RMSE 83.53 µg/m³; persistence (the same station's reference concentration held constant) had MAE 60.06 and RMSE 79.71 µg/m³. The forecast performed better at 06:00 and 07:00, but persistence performed better overall that morning. This is a temporal test at known stations on one captured forecast, independent of the spatial station-holdout test. Forecast issue time was unavailable; lead times are measured from actual capture. The aggregate scorecard is returned by live context and shown in the frontend. Individual measurements are retained locally.
- IDW is a coarse background estimate. Sparse monitoring plus road class is not direct street measurement. Road factors default to 1; use documented illustrative modifiers only as an optional sensitivity analysis. ORS waytype is not proof of traffic volume or park proximity.
- Use Open-Meteo **Air Quality API hourly PM2.5** for time curve, not infer pollutant concentration from mixing height alone. CAMS global grid is regional/coarse. For live mode use a station-anchored regional ratio if covered. For recorded mode use hourly station fields if available. A city-wide multiplier scales all routes similarly; it need not change rankings. Do not script a fake flip. Compare doses by time and show any actual rank change.
- Integrate along segment midpoints at actual arrival times, interpolating between hourly data where appropriate. Dose = sum(C × volume rate × time). Same breathing rate within a mode; illustrative assumptions, not personalized physiology or medical advice.
- Leave one station out from the IDW training set, predict its measured concentration at the same timestamp, compute MAE/RMSE with number of station-time samples. This measures background station interpolation, NOT route dose or street-class validity. No leakage, no invented error chart.
- Do not advise running in hazardous air. Say “lower estimated dose among these routes”; even lower exposure can be harmful; if data missing show that explicitly. Do not claim percentage reduction is a medical risk reduction.

## 7. Execution and checkpoints (IST)
| Deadline | M1 | M2 | M3 | M4 |
|---|---|---|---|---|
| Fri, first 90 min | Fetch ≥3 usable stations + curve; test history | Get ORS key, mode-specific routes, test extra info | AWS credentials/region, deploy hello API | Bootstrap map, choose pilot endpoints, mock JSON |
| Fri 8 PM | Valid synthetic + real/replay snapshot; base IDW | Normalized real routes and segments | Local contract and cache; API skeleton | Map + basic route cards against fixture |
| Fri 11 PM | Scoring + test | Route ranking test | Local end-to-end POST + GET | Connect API; slider displays options |
| Sat noon | Real-data validation chart | Complete modes, missing route fallback | Ingest/scheduler + deployed API | Deployed UI + loading/error states |
| Sat 6 PM | Held-out station and sensitivity report | Benchmark ≥10 pairs where feasible | Cloud logs, throttling, replay | UX polish and script; run entire story |
| Sat 10 PM | Joint code freeze; choose recorded real case and backup labelled synthetic case |
| Sun noon | Fix only blockers; rehearse and verify fresh deployment, no secrets, attribution |
| Sun 5 PM | Video uploaded, README/architecture/repro instructions finished |
| Sun 8 PM | Submit, verify links; keep buffer before official deadline |

Checkpoint rule: 15 min sync every 3–4 hours; each member shares what runs, next dependency, blocker. If OpenAQ coverage fails in 90 min, retain labelled recorded fixtures or use regional baseline with **no street-accuracy claim**. If ORS alternatives fail, test a new endpoint pair/profile or approved waypoint candidates; do not invent routes. If one mode fails, cut cycle first. If AWS deployment fails, prioritize a deployed single end-to-end Lambda path before scheduler/extra polish.

## 8. Demo (~2 min 45 s)
0:00–0:20 Arjun's winter commute/run; AQI alone cannot compare route-level tradeoffs.
0:20–1:20 Live or explicitly recorded replay: choose endpoints, show fastest/minimum estimated dose, time cost, drag departure slider, explain actual change.
1:20–1:50 Show station markers, timestamps, distance and held-out error; note road heuristic limitations.
1:50–2:25 Show engineering diagram and actual AWS API/Lambda/scheduled ingestion/cache logs, no credentials.
2:25–2:45 Concrete measured benchmark or honest zero differences; explain next steps. No fabricated numbers.

## 9. Official documentation and provider notes
- [OpenAQ v3 docs](https://docs.openaq.org/api), [locations](https://docs.openaq.org/resources/locations), [latest caveats](https://docs.openaq.org/resources/latest), [measurements](https://docs.openaq.org/resources/measurements).
- [Open-Meteo Air Quality API](https://open-meteo.com/en/docs/air-quality-api) — use hourly pm2_5; verify terms, availability, actual forecast times and resolutions.
- [ORS host migration](https://ask.openrouteservice.org/t/reducing-the-quota-of-deprecated-api-api-openrouteservice-org/8013) — use current api.heigit.org host, not deprecated api.openrouteservice.org. Confirm exact path and authentication from current docs.
- [ORS restrictions](https://giscience.github.io/openrouteservice/hosted-api-restrictions) — published maximum alternative route count 3; actual count may be lower; confirm behavior with profile.
- [ORS waytype mapping](https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/extra-info/waytype), [extra info](https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/extra-info/).
- [OSM attribution](https://www.openstreetmap.org/copyright); respect route, tile, station, and weather data licenses/terms. 
- [AWS Lambda/API Gateway example](https://docs.aws.amazon.com/lambda/latest/dg/services-apigateway-tutorial.html). Verify account budget/entitlements; don't assume free usage.
- OpenAQ authentication, Delhi monitor coverage, Open-Meteo forecasts, held-out validation and real ORS routing have been verified locally. On a fixed ten-pair running benchmark using December 17 measured pollution and December 19 ORS geometry, all 232 route/departure estimates were available (limited spatial support). Seven of 80 comparisons selected a different minimum-dose candidate, all with estimated reductions below 1% (maximum 0.85%). Local live API smoke tests returned HTTP 200 for walking, running and cycling, with a route-cache hit on repeat. See the [routing benchmark and replay handoff](Member-2-Routing-README.md#real-ors-benchmark--19-dec). The two actual measured-only replay bundles now pass local import, context and compare checks. See [local and AWS runbook](../BACKEND.md) for the final deployment checkpoint.
