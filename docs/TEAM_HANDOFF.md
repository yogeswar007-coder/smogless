# Smogless · Backend handoff

Member 3 maintains this page with each backend change. It covers the local API for the Delhi pilot. Smogless is the working name.

**Member 1 integration update (18 Dec):** `idw-v2` ingestion and route scoring are implemented and the local live context has been verified with the actual historical validation report attached. See the [Member 1 integration handoff](Member-1-Integration-Handoff.md) for the current artifact paths, measured-only replay validator requirements and the specific integration tasks for Members 2–4.

## Quick start

The [backend guide](../backend/README.md) covers local setup, request flow, integration and troubleshooting.

Run `python3 backend/local.py` from the repository root with Python 3.12 (3.10 minimum: M1's air-quality modules need it, and on 3.9 only the synthetic demo runs). No AWS login, provider credentials or package installation is needed for the synthetic demo. Each teammate runs a separate copy on their own machine.

- [Swagger UI](http://127.0.0.1:8080/docs) works offline. Expand POST /v1/compare, click **Try it out**, edit the body and click **Execute**. For context select **synthetic** explicitly. Omitting data_mode requests live data.
- [OpenAPI 3.1 contract](openapi.json) is also served at [/openapi.json](http://127.0.0.1:8080/openapi.json) for importing into development tools.
- [Local console](http://127.0.0.1:8080/) compares two sample paths for walking, running or cycling and displays station examples.
- [Example request](../backend/fixtures/request.json) and [example response](../backend/fixtures/compare.json) form the running demo contract.
- All demo coordinates, route shapes, concentrations and scores are test inputs. Do not claim these as measured results or navigable routes.

## Current scope

Local integration. Live air-quality context and the M1 scoring adapter are working; real route comparisons require the M2 provider and ranking modules. Replays with saved scores can run offline. Measured-only retrospective replay metadata and cloud deployment remain integration milestones.

## Is the local backend working?

Open [GET /health](http://127.0.0.1:8080/health). HTTP 200 means the cache is readable and the synthetic snapshot validates. HTTP 503 means the local demo is degraded. Read `checks.cache` and `checks.synthetic` to isolate the failure. Health checks make no external requests.

`checks.live_snapshot` describes the latest local snapshot only. Expect `missing` on a new checkout. A `fresh` snapshot passes validation, but routing and scoring modules may still be absent. Other states are `stale`, `invalid` and `unknown` (cache read failed). Live requests never fall back to synthetic results.

## Phase 2 · Refresh and recovery

The local server validates and caches the synthetic bundle on startup, then every 3,600 seconds until the process stops. Original observation times stay unchanged. No provider calls or AWS services are involved. Use `python3 backend/local.py --interval 10` to rehearse a refresh every ten seconds, or `--refresh off` to read the fixture directly.

With Member 1's integration and credentials, opt in to real ingestion with `python3 backend/local.py --refresh live`. Respect provider quotas. A single worker waits for the interval after each attempt. Failed checks preserve the last validated data and retry on the next cycle. Expired live snapshots still return HTTP 503. There is no synthetic fallback for live data.

Inspect `scheduler` on [health](http://127.0.0.1:8080/health) for mode, interval, UTC attempt/success times, next attempt, consecutive failures and sanitized error. Times refer to this server process. A failed refresh can coexist with HTTP 200 while the previous demo is usable. The synthetic response includes a warning in that case.

Look for `X-Route-Cache: HIT` or `MISS` on successful synthetic and live comparisons. Concurrent identical requests share a successful candidate fetch within the server. Corrupt route entries are refetched. SQLite evicts expired entries on writes and keeps at most 256 candidate sets, separately from immutable snapshots.

## Phase 3 · Traffic limits and monitoring

Each local server starts with a budget of 10 requests shared by comparison, context and replay listing. It replenishes 2 requests per second up to 10. Each attempt consumes one available request, including invalid inputs. Browser preflights, health checks, metrics, unknown paths and static files are exempt. The budget resets on restart. It applies across tabs and clients of that process.

**Member 4** should check `error.code` on HTTP 429 before deciding when to retry.

| Code | Meaning | Frontend action |
| --- | --- | --- |
| `rate_limited` | The local budget is empty | Read `Retry-After` in seconds, pause submissions and keep the last result visible |
| `quota` | The upstream provider has refused a request, or the demo simulates it | Show “Provider quota reached” and avoid automatic retries. There is no local countdown |

To rehearse a slow refill on a separate port, run `python3 backend/local.py --port 8081 --rate 0.5 --burst 2`. Open [the demo on 8081](http://127.0.0.1:8081/) and click Compare routes several times. Wait for the indicated delay and try again. Use `--rate 0` to disable the limit during local testing. No AWS configuration changes are involved.

**Member 3** can open [GET /metrics](http://127.0.0.1:8080/metrics) from the console's **Request metrics** link. Refresh the page to see a new snapshot.

- `requests` and `statuses` count completed API operations since startup, including failures and throttles. Polling metrics leaves these counters unchanged.
- `counts` separates local throttles, provider quota responses and provider request failures. Cache hits and misses count candidate lookups even if the request later fails. A repaired entry counts as a miss. Recorded routes bypass this cache.
- `latency` reports handler time in milliseconds for the last 256 successful responses per operation. The p50 is the median and p95 is the 95th percentile, both by nearest rank. Unused operations are absent. An operation with only failures shows zero samples and null times.
- Match the response's `request_id` to the JSON line in the server terminal. Logs include operation, status and elapsed time. Validated mode, data source, cache outcome, route count and number of incomplete slots appear where applicable. Logs omit raw URLs, request bodies, coordinates and exception messages. Use [health](http://127.0.0.1:8080/health) to investigate refresh failures.

### Local benchmark

Run `python3 backend/benchmark.py` from the project root. The script starts a temporary loopback server with its own SQLite database, validates the synthetic fixture, disables the local limit and excludes one warm-up request. It times a new HTTP connection through reading the full response body. It checks the cache header and compares each response with the saved example, excluding the request ID and generation time. Only temporary candidates are cleared before each miss, outside the timer.

The [saved run](benchmark.json) used Python 3.9.6 with 100 requests per case and the same synthetic running trip. All 300 timed comparisons matched the example.

| Candidate cache | Clients | p50 (ms) | p95 (ms) |
| --- | ---: | ---: | ---: |
| Miss | 1 | 1.096 | 1.330 |
| Hit | 1 | 0.717 | 0.760 |
| Hit | 4 | 2.605 | 3.227 |

Timings vary by machine. The benchmark includes loopback HTTP overhead, which handler metrics exclude. It measures local software performance only. Live provider latency, deployment performance and exposure accuracy remain unmeasured. To change load, try `python3 backend/benchmark.py --samples 200 --workers 4`.

## Member 4 · Try each UI state

Set `VITE_API_BASE_URL=http://127.0.0.1:8080`. Start Vite at `http://localhost:5173` or set the backend's `ALLOWED_ORIGIN` to the exact frontend origin. Keep credentials out of the browser.

Use [GET /v1/context?data_mode=synthetic](http://127.0.0.1:8080/v1/context?data_mode=synthetic) for station markers and coverage. When `validation` or `grid` is null, omit the corresponding layer or chart. POST this JSON to `/v1/compare`.

```json
{
  "start": [77.21, 28.61],
  "end": [77.23, 28.62],
  "mode": "run",
  "date_local": "2026-12-18",
  "data_mode": "synthetic",
  "scenario": "standard"
}
```

Choose `walk`, `run` or `cycle` with the same sample endpoints and date. Change only `scenario` to test the following cases.

| Scenario | HTTP | Expected UI behavior |
| --- | --- | --- |
| standard (default) | 200 | Show two routes and a comparison for each departure |
| single | 200 | Show one route and no claimed improvement |
| partial | 200 | Route 2 has no estimate. Show incomplete coverage and hide deltas |
| unavailable | 200 | Both doses and the lowest-dose ID are null. Hide the recommendation |
| no_routes | 422 | Show the no-routes message |
| quota | 429 | Show a retry-later message without repeated automatic requests |

Join `options[].scores` to `routes` by `route_id`. One POST returns eight departures. Move the slider locally between 06:00 and 09:30 IST. Convert UTC with `Asia/Kolkata`. Display distance in metres, time in seconds, concentration in µg/m³ and dose in µg. Preserve zero and treat null as unavailable. Show the data mode, warnings and provenance. Reduction compares estimated doses among these candidates only.

## Members 1 and 2 · Python contract

The imports live in [adapters.py](../backend/api/adapters.py). The [synthetic implementation](../backend/api/synthetic.py) exercises the same candidate cache, scoring loop and ranking calls. It assigns placeholder concentrations by route and splits timing evenly across segments. Replace no files in `api/` when adding real modules.

| Owner | Module under backend/ | Callable and output |
| --- | --- | --- |
| 1 | air/providers.py | `fetch_snapshot()` → the inner snapshot object in [the fixture](../backend/fixtures/synthetic.json) with real provenance |
| 1 | air/exposure.py | `score_route(route, departure_utc, mode, snapshot)` → dose, mean concentration, nearest and maximum nearest station distances, quality and notes. API adds route_id |
| 2 | routing/provider.py | `get_candidate_routes(start, end, mode)` → 1–3 candidates with unique IDs, LineString geometry, distance_m, duration_s and segments |
| 2 | routing/rank.py | `rank_candidates(routes, scores)` → fastest_route_id and lowest_dose_route_id, null for the latter if no estimates exist |

Use WGS84 [longitude, latitude]. Each segment needs midpoint, length_m, duration_s and road_class. Segment distances and durations should reconcile with route totals. The client gets route geometry once and no segments. Cache keys separate synthetic scenarios from live candidates. Identical trips reuse routes for an hour. Bump ROUTER_VERSION on a routing change.

Member 1 should provide hourly UTC coverage through the latest arrival, normalized PM2.5, distinct station IDs, mode assumptions, and optional validation. A live fetch expires after two hours. For integration use `python3 backend/local.py ingest` with credentials in the process environment. See the [local integration notes](../BACKEND.md#local-data-integration) for file import.

Member 2's arrival-deadline optimizer is exposed through the optional compare request field `include_arrival_plans` (boolean). When true, the server includes `arrival_plans`, calculated once from the same ranked departure options at 15-minute deadlines from the first departure through the latest candidate arrival rounded up. Each entry specifies feasibility counts, a recommended route/departure/arrival/dose, the latest scored feasible combination, estimated reduction relative to that combination, and a reason when no recommendation exists. Member 4's planner uses these response entries locally, applying the chosen route and departure to the existing map and time strip. Existing clients may omit the field and receive the original response.

## Phase 2 · Recorded datasets

No measured dataset is included. Only import trusted, redistributable, credential-free recordings of public trips. Imported JSON stays under `.local/replays/` and is excluded from the team ZIP. Synthetic data must never be renamed or presented as a recording.

```sh
python3 backend/local.py import-replay --bundle /path/to/recording.json
python3 backend/local.py list-replays
```

The import command validates a JSON object up to 4 MiB and publishes it under its unique replay ID without overwriting an existing file. Use a different ID for a corrected recording. The manifest must match the snapshot. Keep raw observations and exact original timestamps, forecast issue time, attribution, and source request parameters without keys in the dataset. Validation checks structure and coverage. It cannot authenticate measurements or licenses.

| Bundle field | Contents |
| --- | --- |
| manifest | replay_id (1–64 letters, digits, hyphens or underscores), snapshot_id, date_local (YYYY-MM-DD), source, license and forecast_issued_at_utc (null for measured-only replay); optional route_retrieval with provider, profile, attribution and original UTC retrieval timestamp or date |
| query | Exactly start, end and mode as in the example request |
| snapshot | Normalized recorded snapshot with data_mode set to recorded, matching hourly curve, station readings, UTC anchor and fetch times, sources, model version and assumptions |
| routes | One to three saved candidates including validated segments. Distances and durations must sum within 1% of the route totals |
| route_provenance | Provider, profile and required attribution as public text |
| options (optional) | Eight objects with departure_utc and scores in the [comparison response format](../backend/fixtures/compare.json). Each slot must cover every route ID. Only provide estimates computed for this exact snapshot and trip |

**Member 4** can populate a picker with [GET /v1/replays](http://127.0.0.1:8080/v1/replays). Refresh the local console after import. Use an item's `request` unchanged for comparison and its `replay_id` with `data_mode=recorded` for context. The server returns a `replay` object with source, license, date and scoring method. Keep the historical label visible.

- **saved** reuses supplied scores and derives rankings and deltas locally. It does not call live providers.
- **modules** calls Member 1 for scores and Member 2 for ranking. Missing modules return HTTP 503. Station context remains available.
- An empty catalog is normal initially. `rejected` counts invalid files. Direct requests for missing or invalid recordings return 422. A malformed ID returns 400.

## Decisions to confirm

- Members 1 and 2 should confirm the pilot bounds [77.17, 28.57, 77.26, 28.66], 10 km cap and a public route pair with usable measurements.
- Confirm module paths and pinned dependencies before merging. Agree on which modes have verified access profiles before showing live results.
- Recorded mode needs matching measured observations, route segments and a redistributable source manifest. No recorded dataset is bundled.

## Verification and history

From the repository root, run the following checks with no credentials. The smoke test starts a temporary loopback server.

```sh
(cd backend && python3 -m unittest discover -s tests)
python3 backend/smoke.py
```

| Phase | Change | Impact on teammates |
| --- | --- | --- |
| Local baseline | SQLite cache, context and comparison endpoints | Use the fixed Delhi pair for three travel modes |
| 1 · Health | Added GET /health | Check demo readiness separately from live snapshot status |
| 1 · Mock integration | Added isolated scenario caching and mock data, route, scoring and ranking functions | Test six outcomes without external requests. Existing requests still work |
| 1 · API documentation | Added GET /docs and GET /openapi.json to the local server | Inspect, edit and execute sample requests without installing Swagger |
| 1 · Verification | Passed 19 tests on Python 3.9 and 3.12, HTTP and CORS smoke checks, OpenAPI validation and all 18 mode/scenario combinations | Browser checks covered Swagger execution, partial data and simulated quota errors |
| 2 · Scheduler | Hourly synthetic validation, opt-in live ingestion and recovery | Monitor status and last success through /health |
| 2 · Replays | CLI import, catalog and console picker | Use recorded data only when a real bundle is available |
| 2 · Cache | Bounded SQLite candidates, shared fetches and invalid-entry repair | Read the cache header when diagnosing repeated requests |
| 2 · Verification | 27 tests passed on Python 3.9 and 3.12. OpenAPI, HTTP and CORS checks passed. All 12 successful mode/scenario pairs hit the cache on repeat | A clean ZIP extraction passed replay import with disposable test data and recovered after a restart with a broken fixture. No real measurements were used |
| 3 · Rate limits | Shared local request budget and browser-readable Retry-After | Distinguish temporary throttling from upstream quota errors |
| 3 · Observability | Added /metrics, structured operation logs and an isolated HTTP benchmark | Check cache outcomes, errors and recent latency without exposing trip inputs |
| 3 · Verification | 37 tests passed on Python 3.9 and 3.12, including concurrent bursts, refill, provider failures, recovery and log privacy. HTTP, CORS and OpenAPI checks passed | The smoke test exercises throttling on its own temporary server. Requests to a supplied URL only run the standard synthetic checks |

**Next work** depends on real routing and exposure modules from Members 1 and 2 and a permitted recording for replay. Repeat the measurements with those inputs and test the frontend's handling of both 429 responses. Phases 1–3 cover local development. Earlier deployment bundles do not include these changes.

When changing the backend, update this page, the OpenAPI contract and relevant tests together. Include any changed paths, new fields, examples, teammate actions and verification results. The [source handoff](TEAM_HANDOFF.md) is the current version. Any exported ZIP is a point-in-time copy.
