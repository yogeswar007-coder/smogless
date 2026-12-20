# BreathRoute frontend

A map page that compares walking, running and live cycling routes in central Delhi by estimated inhaled PM2.5, and finds the lowest-dose departure from 06:00 to 09:30 IST that meets an arrival deadline. Owner: Member 4.

React 19, TypeScript and Vite, with MapLibre on OpenFreeMap tiles (no key). There is no state library and no UI kit.

## Run it

Node 22.12 or newer.

```sh
cd frontend
npm install
npm run dev          # http://localhost:5173, uses the bundled synthetic fixtures
```

To use M3's API instead, start the backend from the repository root with `python3 backend/local.py`, then run:

```sh
VITE_API_BASE_URL=http://127.0.0.1:8080 npm run dev
```

| Variable | Meaning |
|---|---|
| `VITE_API_BASE_URL` | API base URL. Leave it empty to use the bundled fixtures. **This value is public.** Never put a key in any `VITE_` variable. |
| `VITE_DATA_MODE` | `synthetic` (default), `live` or `recorded`. A link can override it with `?data=live`. |

## Links

The address bar always holds the current trip, so a link reopens the same comparison:

```
/?start=india-gate&end=lodhi-garden&mode=run&at=07:30
/?start=77.21,28.61&end=77.23,28.62&mode=run          # M3's synthetic demo trip
```

## See every state

| Add to the URL | Works with | Shows |
|---|---|---|
| `?fixture=different` | Fixtures | Two routes where the lower-PM2.5 route is not the fastest |
| `?fixture=single-route`, `missing-scores`, `partial-coverage` | Fixtures | The edge cases |
| `?fixture=error-503`, `error-429`, `error-network` | Fixtures | The error screens |
| `?data=live` | API | Live air data. The trip date is the next morning that's fully ahead of the latest reading. |
| `?data=synthetic&bundled=1&start=india-gate&end=lodhi-garden&mode=run` | Bundled fixtures, even with API configured | Public fallback demonstration without a scoring API request. |
| `?data=recorded&replay=<id>` | API | A recorded replay, on its own date |
| `&scenario=single`, `partial`, `unavailable`, `no_routes`, `quota` | M3's API, synthetic data | M3's test scenarios |

## Checks

```sh
npm test             # unit tests (vitest): wording rules, AQI bands, link parsing
npm run build        # type check + production build
```

What the unit tests pin down:
- The percentage only comes from the payload's doses, and is left out when the baseline is missing or zero.
- `null` is never shown as 0.
- An unestimated route is never claimed to be worse.
- Nothing says "safe" or "healthy".

## Deploy (AWS Amplify)

`amplify.yml` (at the repository root, where Amplify reads it) holds the build. It runs the tests before building, so a failing test never deploys. Set `VITE_API_BASE_URL` and `VITE_DATA_MODE` in Amplify's environment variables. The backend must then allow the Amplify domain as a CORS origin.

## Where things are

```
src/api/        types.ts (the contract), client.ts (HTTP, fixtures, normalizing M3's context)
src/config/     pilot.ts: places, default demo trip and mode notes the frontend owns
src/lib/        pure logic with tests: compare (wording), exposure (dose formula, data quality, chart ticks),
                aqi (CPCB bands), sun (daylight), places (search labels), tripDate (incl. live start times), tripLink, geo, format
src/components/ RouteMap, TripControls (places, Walk/Run, "Leaving [day] from [time]"), RouteComparison
                (answer first: headline, route cards, then the rest), TimeStrip (when to leave),
                RouteOptions (route cards), ArrivalPlanner ("Need to arrive by a set time?"), IndoorPlaces
                (gyms and indoor sports near the start when every route is Poor air; Amazon Location),
                ExposureDetails ("What this means for you": dose chart, formula, station distance, data
                quality, MAE/RMSE), AirFooter (today's air, forecast check, "How we estimate" dialog,
                sample/live data switch), ForecastScorecard, AirBand, Winter (decoration only: snowfall + switch, the night/dawn theme switch, header lights, the
                masked-snowman scene, map frost, loading snowman)
src/fixtures/   synthetic payloads, clearly labelled. Two trips (India Gate to Lodhi Garden, Khan Market to
                Safdarjung's Tomb) with real OSM routes and the router's own walking times; running is the
                router's distance at a stated 8 km/h. Air numbers are synthetic.
scripts/        make_fixtures.py: rebuilds the fixtures (add --fetch to ask the OSM router again)
```

`handoff/` has one note per teammate: what the frontend takes from their work and what it needs from them (`FOR-M1-air-quality.md`, `FOR-M2-routing.md`, `FOR-M3-backend.md`, which also lists the API contract).

## Data and credits

Map data © OpenStreetMap contributors, with tiles by OpenFreeMap. The data sources come from the API and are credited in the "About these numbers" panel. Synthetic data is always labelled as synthetic. Air quality bands follow India's National AQI breakpoints for PM2.5 (CPCB).
