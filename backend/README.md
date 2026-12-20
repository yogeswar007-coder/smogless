# Smogless backend

Member 3 maintains the Delhi pilot API. It compares estimated PM2.5 exposure for up to three route candidates at eight morning departures. The bundled synthetic data supports UI development only. It provides no evidence about actual pollution, route safety or navigability.

## Run locally

From the project root containing `backend/` and `docs/`, use Python 3.12 (3.10 is the minimum for the air-quality modules and the test suite; on 3.9 only the synthetic demo runs). The demo needs only the standard library.

```sh
python3 backend/local.py
```

Open the [console](http://127.0.0.1:8080/) or [interactive API docs](http://127.0.0.1:8080/docs). In a second terminal, from the same root, run

```sh
curl -sS http://127.0.0.1:8080/health
curl -sS 'http://127.0.0.1:8080/v1/context?data_mode=synthetic'
curl -i -H 'Content-Type: application/json' --data-binary @backend/fixtures/request.json http://127.0.0.1:8080/v1/compare
```

Expect HTTP 200, two synthetic routes and eight options for the sample trip. A missing live snapshot is normal on a fresh checkout. Repeat the last command to see `X-Route-Cache: HIT`. Stop the server with Control+C.

## Frontend integration

Member 4 can set `VITE_API_BASE_URL=http://127.0.0.1:8080`. Serve the frontend at `http://localhost:5173` or start the backend with `ALLOWED_ORIGIN` set to a comma-separated list of exact allowed origins. Keep API credentials on the server. Context announces the exact saved trip in synthetic and recorded mode. The latest frontend selects a covered live morning from `anchor_utc` and `coverage_utc` and accepts recorded links with an explicit replay ID.

| Endpoint | How to use it |
| --- | --- |
| GET /health | Check cache, synthetic snapshot and refresh status |
| GET /metrics | Inspect request counts, cache activity, errors and recent handler times |
| GET /v1/context | Pass data_mode explicitly to retrieve station markers, bounds and time coverage |
| GET /v1/replays | List imported recordings. An empty list is expected initially |
| POST /v1/compare | Send the [sample JSON](fixtures/request.json) and use the [response example](fixtures/compare.json) to build the route view |
| GET /v1/briefing | `lang=en` or `hi` plus data_mode: the spoken morning air report. Fixed templates filled from the snapshot ([briefing.py](api/briefing.py)); Amazon Polly audio as base64 MP3 when `BRIEFING_AUDIO=true` (set in the SAM template), otherwise text only |

Use `[longitude, latitude]` in WGS84. The sample supports walk, run and cycle at the supplied coordinates and date. Join each option's scores to routes by `route_id`. Convert UTC to Asia/Kolkata. Move the slider locally from 06:00 through 09:30 IST in 30-minute steps. Keep null estimates distinct from zero and hide unavailable comparisons.

## How a comparison works

1. [local.py](local.py) accepts loopback HTTP requests. [http.py](api/http.py) handles CORS, request IDs, throttling, JSON responses and logs.
2. [service.py](api/service.py) validates the trip and selects the snapshot. Omitting `data_mode` selects live data. Live failures never silently return synthetic data.
3. Synthetic and live requests reuse valid route candidates for one hour. [local_cache.py](api/local_cache.py) stores them in `.local/smogless.sqlite3`. Only candidates are cached for comparisons. Scores are computed for each departure. Recorded requests use imported routes and can reuse saved scores.
4. [adapters.py](api/adapters.py) connects Member 1's air data and exposure functions with Member 2's route provider and ranking functions. The API checks arrival coverage and returns geometry once per route, plus scores and available comparisons for each departure.

The [scheduler](api/scheduler.py) validates the synthetic fixture on startup and hourly, retaining the previous valid version on failure. Live ingestion requires provider modules, credentials and explicit opt-in. [Team handoff](../docs/TEAM_HANDOFF.md) covers module signatures, snapshot requirements, replay imports, failure scenarios and phase history.

## Troubleshooting

| Result | Next action |
| --- | --- |
| 400 or 422 | Check JSON, coordinates, mode, date and forecast coverage against the [OpenAPI contract](../docs/openapi.json) |
| 429 rate_limited | Wait the Retry-After seconds. The three /v1 operations share 2 requests per second with a burst of 10 by default |
| 429 quota | Show the provider quota message and avoid automatic retries |
| 502 or 503 | Check /health and match request_id to the terminal log. Verify provider modules and snapshot freshness for live requests |

## Verify changes

```sh
(cd backend && python3 -m unittest discover -s tests)
python3 backend/smoke.py
python3 backend/benchmark.py
```

The last two commands start temporary loopback servers. The benchmark uses a disposable SQLite database. Compare with the [synthetic baseline](../docs/benchmark.json). The Dec 19 real-provider loopback test returned HTTP 200 for live context and compare (three routes and 24/24 available estimates), followed by a route cache hit. Both measured-only ORS replays returned HTTP 200 and 24/24 available estimates per trip, exactly reproducing the M2 benchmark. AWS deployment remains unverified.

Keep [the handoff](../docs/TEAM_HANDOFF.md), API contract and tests in sync. Keep private trips, provider keys and local databases out of Git.
