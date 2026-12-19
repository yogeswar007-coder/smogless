# For M3 (AWS and backend): contract notes and asks from the frontend

From M4 (frontend), 19 Dec 2026. **Checked against `main` at `854efc5`** (your API plus M1's idw-v2 engine) with `backend/local.py` on Python 3.12. The frontend's production build passes against your API in every scenario: `standard`, `single`, `partial`, `unavailable`, `no_routes` and `quota` (16/16 browser checks, clean console).

The frontend needs **no changes** to work with your current API. The asks below make the deployed demo work and look right.

---

## Asks, most important first

### 1. The deployed API URL and the Amplify domain (blocks deployment)

- Send me the API Gateway URL. I build with `VITE_API_BASE_URL=<url>`. It's public by design, so no keys are involved.
- **Amplify is live: `https://smogless.amplify.app`** (Amplify Hosting, ap-south-1, root directory `frontend`, deploys on every push to `main`). Use it as your stack's `FrontendOrigin`, exactly as written, with no trailing slash. The link-preview image in `index.html` now points at it.
- Amplify settings: `amplify.yml` (repo root) is ready (monorepo `appRoot: frontend`, Node 22, runs the tests, publishes `dist`). Set `VITE_API_BASE_URL` and `VITE_DATA_MODE` (`synthetic` until live data works) as Amplify environment variables.

### 2. A demo trip your synthetic API accepts

Synthetic `/v1/compare` only accepts `[77.21, 28.61] → [77.23, 28.62]`, with exact equality. "Try a sample trip" sends India Gate → Lodhi Garden, gets `422 fixture`, and shows "The demo only covers the sample trip."

Pick one:
- **(a) Use the frontend's fixtures as your synthetic data (M4's preference for the video).** They have real OSM walking geometry and router walking times, for two trips: India Gate → Lodhi Garden and Khan Market → Safdarjung's Tomb. Files: `frontend/src/fixtures/synthetic-compare-*.json`, built by `frontend/scripts/make_fixtures.py` from `frontend/scripts/osm-foot-routes/`.
- **(b) Announce your trip in context.** The frontend already reads these fields:
  ```json
  "demo_trip": { "start_id": "demo-start", "end_id": "demo-end", "mode": "run" },
  "landmarks": [ { "id": "demo-start", "name": "…", "coord": [77.21, 28.61] },
                 { "id": "demo-end",   "name": "…", "coord": [77.23, 28.62] } ]
  ```

### 3. More than one allowed origin

`ALLOWED_ORIGIN` takes one exact origin. Production needs the Amplify domain, and development needs `http://localhost:5173`. A comma-separated list would cover both.

### 4. Expose two headers to the browser (one line in `backend/api/http.py`)

Browsers hide non-standard response headers from cross-origin JavaScript unless the server exposes them:
```python
"access-control-expose-headers": "Retry-After, X-Request-ID",
```
The frontend already reads both. Until then a 429 says "Wait a few seconds" instead of the exact wait.

### 5. Running pace: done in this push, please review

`backend/api/service.py` now builds the compare `assumptions` with `assumptions_for(snapshot, mode)`. That's M1's mode assumptions, plus `run_speed_km_h` from M2's `routing.segments.configured_run_speed_kmh()` (8.0 unless `RUN_SPEED_KMH` is set), for run mode on non-synthetic data. `test_air_integration` asserts it, and `docs/openapi.json` documents it.

**Checked end to end on 19 Dec** with real keys in `.env`: `local.py ingest` loaded 15 live stations. A live `/v1/compare` (India Gate → Lodhi Garden, run, 2026-12-20) returned 3 real ORS routes, 24 scored departures and `run_speed_km_h: 8.0`. The frontend showed it with no console errors, as did a comparison of two arbitrary map points.

### 6. Python version: done in this push, please review

M1's `backend/air/` needs Python 3.10 or later (`int | str` syntax); on 3.9, 7 test modules failed to import. M4's push standardizes on **Python 3.12**, which `infra/template.yaml` already uses for Lambda:
- `README.md`, `BACKEND.md`, `backend/README.md` and `docs/TEAM_HANDOFF.md` say Python 3.12 (3.10 minimum).
- `backend/local.py` now has `warn_old_python()`, a one-line warning at startup on Python older than 3.10. Checked: on 3.9 the synthetic demo still answers `/v1/context` and `/v1/compare` with 200; on 3.12 there's no warning and all 98 tests pass.
- The historical "passed on 3.9 and 3.12" verification rows in `TEAM_HANDOFF.md` are left as they were, because they record past runs.

### 7. Optional context fields

| Field | Today | If you add it |
|---|---|---|
| `modes[]` (`mode`, `available`, `breathing_rate_l_min`, `note`) | Defaults from M1's README; Cycle is off | Your values win, e.g. turn Cycle on |
| `sources[]` as `{name, url, role}` | Strings accepted; known names get links | Links for every source |
| `stations[].provider` | Not shown | Shown in the station popup |
| `validation` | `null` shows "Not tested against real stations yet." | M1's report shows MAE and RMSE under "The numbers for this route" |

### 8. Place search with Amazon Location Service (done 20 Dec: `GET /v1/places` deployed; the Start and Destination fields search it)

Today people can only choose from a short landmark list or tap the map. We want Uber/Rapido-style search: type a street, market or block ("Prithviraj Road", "Block 5, Lodhi Colony") and pick from suggestions. **We'll use Amazon Location Service for this.** It's also a visible AWS piece for the judges.

What's needed from you:
- **Enable Amazon Location Service (Places)** in the team's AWS account and region, and check it's available in that region (Mumbai, `ap-south-1`, or another).
- **Add `GET /v1/places?q=<text>` to the API Lambda.** It calls the Places API with the Lambda's IAM role, so there's no API key, and nothing reaches the browser (`VITE_` variables are public).
- **IAM** in `infra/template.yaml`, on the `Api` function: allow the Places action you call (for example `geo-places:Suggest`) on `arn:${AWS::Partition}:geo-places:${AWS::Region}::provider/default`. Add the route under `Events` like `/v1/context`.
- **Limit results to Delhi**, using a bounding box around the pilot zone plus a few km, with country India. That way places just outside still show up, and the frontend can grey them out with "Outside the area we cover".
- **Response the frontend would like:**
  ```json
  { "places": [ { "id": "…", "name": "Khan Market", "address": "Khan Market, New Delhi, Delhi 110003", "coord": [77.2265, 28.6001] } ], "request_id": "…" }
  ```
  Every place needs a position. If your Places call returns only IDs, resolve positions in the Lambda so the browser makes one request per search.
- **Errors:**
  - `400` when `q` is under 2 or over 80 characters
  - `429 rate_limited` when Amazon throttles
  - `503` when search isn't set up (no permission, or boto3 missing locally)

  The frontend will fall back to the landmark list on any error.
- **Privacy:** don't log the search text. Log its length if anything, since people may type their home street.
- **Cost:** each search is billed. The frontend will only search after 2 characters and a 300 ms pause in typing. Each route has its own API Gateway throttle (2 requests/s, burst 5), which covers one person typing.

**Once the endpoint is deployed, M4 will build the frontend side:** a search box in each start/destination field, our landmarks as instant suggestions, Amazon results after the pause, keyboard support, and the place name carried into shared links.

---

## What the frontend relies on (please tell M4 before changing)

**Context.** `snapshot_id`, `data_mode`, `anchor_utc`, `pilot_bounds` (4 numbers) and `stations[]` are required. Without them the user sees "could not read".

**Compare.**
- One response holds all eight departures, so picking a time never calls the API.
- Each option's `scores` has one entry per route. `fastest_route_id` and `lowest_dose_route_id` may be null.
- `null` means "not available" and is never shown as 0.
- The frontend computes percentages itself with the README formula; they match your `reduction_pct`.

**Request.**
```json
{ "start": [lon, lat], "end": [lon, lat], "mode": "run", "date_local": "YYYY-MM-DD", "data_mode": "synthetic" }
```
`"scenario"` is added only in synthetic mode, and only when the page link has `?scenario=`.

**Errors.** The UI keys off `error.code` first, then the HTTP status:

| Code or status | Title the user sees | Action offered |
|---|---|---|
| `no_routes` (422) | No walkable route was found between these points. | Move a point closer to a street |
| `fixture` (422) | The demo only covers the sample trip. | Try the sample trip |
| `rate_limited` (429) | Too many requests right now. | Compare again (waits `Retry-After` when exposed) |
| `quota` (429) | The route provider has reached its limit for now. | None, no auto-retry |
| 400 | Those trip details were not accepted. (plus your `error.message`) | Change the trip |
| other 422 | This trip can't be compared yet. (plus your `error.message`) | Try the sample trip |
| 502 | A data provider didn't respond. | Compare again |
| 503 | There's no air data to use right now. | Compare again |
| 504 / client timeout | The comparison took too long. | Compare again |
| network failure | BreathRoute couldn't be reached. | Compare again |
| 200 with the wrong shape | We couldn't read the results. | Compare again |

The request ID isn't shown to users. It's on the error element as `data-request-id`, so it's visible in browser dev tools when you debug a report.

## How to reproduce

```sh
python3.12 backend/local.py                    # repo root; allows http://localhost:5173
cd frontend && VITE_API_BASE_URL=http://127.0.0.1:8080 npm run dev
# http://localhost:5173/?start=77.21,28.61&end=77.23,28.62&mode=run
# add &scenario=partial (or single, unavailable, no_routes, quota)
```
