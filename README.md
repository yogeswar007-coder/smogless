# Smogless

**Your miles, with fewer micrograms.**

You enter a start and a destination. Smogless compares real walking, running and cycling routes by how much PM2.5 you would breathe in, alongside distance and time. It also checks whether leaving earlier or later would lower your exposure and still get you there before your deadline.

**[Open the live app](https://smogless.amplify.app/?data=live&start=lodhi-garden&end=india-gate&mode=run)** · [Offline demo with sample data](https://smogless.amplify.app/?data=synthetic&bundled=1&start=india-gate&end=lodhi-garden&mode=run) · [Live API](https://lyosxc9jrb.execute-api.ap-south-1.amazonaws.com/v1/context?data_mode=live) · [Demo and evaluation guide](docs/DEMO.md)

<!-- Demo video: add the link here before submitting. -->

Built in 48 hours for **Winter Hacks** (WeMakeDevs × AWS), 18–20 December 2026. The project began as *BreathRoute*, and some internal docs still use that name.

---

## The problem

Navigation apps pick routes by distance, speed and traffic, and ignore the air you breathe on the way. Air quality apps show one AQI number for the city or the nearest station and leave the rest to you. Neither tells you:

- whether moving your 6 AM run by half an hour helps,
- how much more PM2.5 you take in running hard than walking slowly,
- which streets would lower your exposure and still get you there on time.

Smogless answers those questions.

Delhi makes this hard. Pollution changes quickly between neighbourhoods and hours, and the monitoring stations are spread unevenly, with frequent gaps in their data. Smogless combines these scattered readings with hourly forecasts to estimate exposure for each route. Where the data is thin, it says so.

## Who it's for

Anyone in Delhi who goes outside. The current pilot covers central Delhi.

- **Runners** can find a cleaner route or a fresh 3 km or 5 km loop.
- **Commuters and cyclists** can trade a little travel time for cleaner air when it's worth it.
- **Parents** can plan walks to and from school.
- **Anyone** can use it to decide whether to go out or train indoors today.

## What we found

We measured how much the choice of route and the choice of departure time each matter. The finding shaped the product.

| Question | Result |
|---|---|
| **Does picking a different route help?** | Rarely. On a fixed benchmark of 10 running trips (29 candidate routes, 80 route-and-time comparisons), the lowest-dose route was different from the fastest route in 7 of 80 cases. The largest estimated saving was **0.85%**. |
| **Does picking a different departure time help?** | Yes. In a live check on 20 Dec (Lodhi Garden → India Gate, running, arrive by 08:00 on 21 Dec), leaving at 06:00 gave an estimated 257.80 µg dose, compared with 288.51 µg for leaving at 07:30. That is **10.64% less**. |

Within a small area, every route breathes roughly the same background air, so in our data the timing mattered more than the path. Smogless therefore leads with *when to leave*, and shows route differences honestly, including when there is "no meaningful difference". The live figures change with each hourly data refresh.

## What you can do

- **Compare routes.** Pick a start and end (search, landmark or map pin) and walk, run or cycle. You get up to three real routes, each with distance, time, estimated dose and average PM2.5.
- **Choose when to leave.** A time strip shows all eight departures from 06:00 to 09:30, so you can see how the dose changes through the morning.
- **Arrive by a deadline.** Set "arrive by 08:00" and Smogless picks the lowest-dose route and departure that still arrives on time.
- **School walk mode.** Plan a child's walk around when school starts, offering only departures before the bell.
- **See why.** *What this means for you* opens the dose chart, the formula, the distance to the nearest monitoring station, data quality and the model's measured error.
- **Air map and Smog Clock.** A 12 × 12 grid of modelled PM2.5 across the pilot area, hour by hour.
- **December Smog Calendar.** Measured morning PM2.5 for each day this month, from monitoring stations only, with no estimates.
- **Running companion.** Suggests the next better departure, gives a regional outlook, and offers a 3 km or 5 km *Mystery Run*: a round trip chosen for a lower estimated dose.
- **Spoken air report.** A morning briefing read aloud in English or Hindi by Amazon Polly.
- **Indoor options.** When every route is in *Poor* air or worse, it shows nearby gyms and indoor sports venues.
- **Share a trip.** The URL holds the whole trip, so a link reopens the same comparison.

## How it works

1. **Ingest (hourly).** A scheduled Lambda fetches measured PM2.5 from OpenAQ monitoring stations (CPCB and AirNow sources) and the hourly Open-Meteo CAMS forecast. It checks the data, then stores a snapshot in DynamoDB.
2. **Routes.** openrouteservice returns up to three legal routes for the chosen mode. Each route is split into segments, with a length, a duration and a road class for each.
3. **Air along the route.** For every segment, the model estimates PM2.5 at the time you would actually reach that segment. It uses inverse-distance weighting of up to five stations within 5 km, scaled over time by the forecast.
4. **Dose.** Dose (µg) = Σ concentration × breathing rate × time on segment. Breathing rates are illustrative fixed values: walk 20, cycle 40, run 50 L/min.
5. **Recommend.** One request scores every route at all eight departures. The app then switches times and deadlines instantly, with no extra calls.

Every estimate carries a quality label: *adequate*, *limited* or *unavailable*. Missing data is shown as missing, never as zero pollution. If any segment of a route can't be estimated, that route gets no dose and no recommendation. Full model details are in the [team specification](docs/TEAM_SPEC.md#current-air-quality-model-idw-v2-18-december-2026).

## Built on AWS

```mermaid
flowchart LR
  Git[GitHub main] --> Amplify[AWS Amplify Hosting]
  Amplify --> UI[React + MapLibre app]
  UI <-->|HTTPS JSON| APIGW[Amazon API Gateway]
  APIGW <--> API[Scoring Lambda]
  Sched[Amazon EventBridge Scheduler] -->|every hour| Ingest[Ingestion Lambda]
  OpenAQ[OpenAQ stations] --> Ingest
  CAMS[Open-Meteo CAMS forecast] --> Ingest
  Ingest --> DDB[(Amazon DynamoDB<br/>snapshots + route cache)]
  DDB <--> API
  ORS[openrouteservice] <--> API
  API <--> Loc[Amazon Location Service]
  API <--> Polly[Amazon Polly]
  API --> CW[CloudWatch + X-Ray]
  Ingest --> CW
```

| Service | What it does here |
|---|---|
| **AWS Lambda** (Python 3.12) | Two functions: hourly ingestion, and the API that scores routes. |
| **Amazon API Gateway** (HTTP API) | The public `/v1` API. |
| **Amazon EventBridge Scheduler** | Runs ingestion every hour, so the API never fetches air data per request. |
| **Amazon DynamoDB** | Stores air snapshots and caches routes, keyed by endpoints, mode and adapter version. |
| **Amazon Location Service** | Place search, reverse geocoding for dropped pins, and nearby indoor venues. |
| **Amazon Polly** | The spoken English/Hindi morning air report (neural voice *Kajal*). |
| **AWS Amplify Hosting** | Builds and serves the frontend on every push to `main`. Tests must pass before deployment. |
| **Amazon CloudWatch + AWS X-Ray** | Logs, a health dashboard, a 5xx alarm and Lambda traces. |
| **AWS Budgets** | An optional cost guard. |
| **AWS SAM / CloudFormation** | All backend infrastructure is code in [`infra/template.yaml`](infra/template.yaml), deployed to `ap-south-1` (Mumbai). |

No API keys reach the browser. Provider keys stay in the Lambda environment, and the frontend only knows the public API URL.

## How accurate is it?

We measured the model's error and report it, including where it does badly.

| Test | Result |
|---|---|
| **Spatial, leave one station out** (17–18 Dec): hide a station, predict it from the rest, compare | 244 station-hours, 8 held-out stations. MAE **34.37**, RMSE **45.86** µg/m³. That is **20.5% lower MAE** than a plain average of the nearby stations (43.26) on the same 244 folds. |
| **Model upgrade on a separate date** (16 Dec, settings fixed in advance) | Adding stations in a 5 km buffer cut MAE from 34.26 to 31.46 and RMSE from 47.61 to 41.43 µg/m³ (163 matched station-hours). |
| **Forecast check** (20 Dec, 06:00–10:00 IST, 16 stations) | Forecast MAE 64.76 vs 60.06 µg/m³ for simply holding the current value constant. The forecast did better at 06:00 and 07:00 but worse overall that morning. |
| **Road-type sensitivity** | Adding 10–20% extra pollution for major roads changed none of the recommended routes. The live model uses no road multiplier. |

The app shows these numbers to users too. Full method, provenance and reproduction commands: [demo and evaluation guide](docs/DEMO.md) and [Member 1 progress log](docs/Member-1-Progress.md).

### Limitations

- **Coarse air data.** About 15–17 monitoring stations cover the pilot area plus its buffer. Most live estimates are labelled *limited* quality. This is a background estimate, not a street-level measurement.
- **Route-level dose is not validated.** We validated station interpolation and the forecast separately. Nobody has walked these routes with a sensor.
- **Illustrative breathing rates.** They are the same for everyone in a mode, not personal physiology.
- **Pilot area only:** central Delhi, `[77.17, 28.57, 77.26, 28.66]`.
- **Not medical advice.** A lower estimated dose is not a safe dose. Smogless never calls air or a route "safe" or "healthy", and the frontend tests enforce that wording.

## Run it yourself

**Requirements:** Python 3.12 and Node.js 22.12 or newer.

**Quickest way to try it (no keys needed):**

```bash
cd frontend
npm ci
npm run dev        # http://localhost:5173 with bundled sample data
```

**Local API with live data:**

```bash
python -m pip install -r backend/requirements.txt
cp -n .env.example .env && chmod 600 .env   # add your OpenAQ and openrouteservice keys
set -a; source .env; set +a

python backend/local.py ingest              # fetch a live air snapshot
python backend/local.py                     # API and console on http://127.0.0.1:8080

cd frontend && VITE_API_BASE_URL=http://127.0.0.1:8080 npm run dev
```

Keys: [OpenAQ](https://explore.openaq.org/register) and [openrouteservice (HeiGIT)](https://account.heigit.org/). Open-Meteo needs no key. `python backend/local.py` with no keys runs the synthetic demo.

**Tests:**

```bash
(cd backend && python -m unittest discover -s tests)
(cd frontend && npm test && npm run build)
```

GitHub Actions runs these checks, plus a SAM template validation, on every push ([`ci.yml`](.github/workflows/ci.yml)).

**Deploy to AWS:** the backend deploys with SAM to the `smogless-demo` stack, and Amplify builds the frontend from [`amplify.yml`](amplify.yml). Step-by-step instructions, including IAM boundaries: [BACKEND.md](BACKEND.md).

## API

| Endpoint | Purpose |
|---|---|
| `POST /v1/compare` | Score up to three routes at all eight departures. With `include_arrival_plans: true`, also returns the best plan for each arrival deadline. |
| `GET /v1/context` | Current snapshot: stations, hourly forecast, Smog Clock grid, validation report. |
| `GET /v1/briefing?lang=en\|hi` | Spoken morning air report (text and Polly MP3). |
| `GET /v1/places`, `/v1/places/reverse`, `/v1/places/nearby` | Place search, pin-to-address, and indoor venues (Amazon Location). |
| `GET /v1/replays` | List recorded replay days (local only). |
| `GET /health` | Cache and snapshot status. |

Errors use typed JSON (`400`, `422`, `429`, `502`, `503`), each with a `request_id`. OpenAPI: [`docs/openapi.json`](docs/openapi.json).

## Repository

```
backend/
  air/          air-quality model: providers, IDW, forecast, dose, validation, replay
  routing/      openrouteservice adapter, segments, ranking, loops
  api/          Lambda handlers, compare service, cache, places, briefing, monitoring
  tests/        unit tests (standard library only)
  local.py      local API and console
frontend/       React 19 + TypeScript + Vite, MapLibre with OpenFreeMap tiles
infra/          AWS SAM template and deployment helpers
docs/           demo guide, team spec, member handoffs, OpenAPI
```

Deeper reading: [team specification and data contracts](docs/TEAM_SPEC.md) · [backend guide](backend/README.md) · [frontend guide](frontend/README.md) · [routing benchmark](docs/Member-2-Routing-README.md).

## Data and attribution

- PM2.5 observations: [OpenAQ](https://openaq.org/), from CPCB and AirNow monitoring stations
- Forecast: [Open-Meteo Air Quality API](https://open-meteo.com/en/docs/air-quality-api), CAMS Global
- Routes: [openrouteservice](https://openrouteservice.org/) (HeiGIT)
- Map data: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), tiles by [OpenFreeMap](https://openfreemap.org/)
- Places and geocoding: [Amazon Location Service](https://aws.amazon.com/location/)

Our recorded replay of 17 December works locally but isn't in the public build. The CPCB station licence metadata doesn't state redistribution terms, so we left it out.

## Team

### Vaithish · Data science and environmental modelling ([@Vaithish-techie](https://github.com/Vaithish-techie))

Air monitors in Delhi are unevenly spread and their readings often have gaps. Vaithish built the pipeline that fills those blind spots and turns raw readings into exposure estimates you can compare between routes.

- Pulled live PM2.5 from OpenAQ and hourly forecasts from Open-Meteo, and cleaned up missing values, mismatched timestamps and patchy station coverage before any calculation.
- Estimated air quality between stations with inverse distance weighting (closer stations count more), combined with a time model, so the app can predict the air at any point and time.
- Replaced a single citywide average with dose scoring segment by segment, weighted by breathing rate per activity: a runner breathes in far more air than a walker on the same stretch.
- Validated the model on 244 held-out station-hours, with 20.5% lower MAE than a local station average. Also tested the forecast's accuracy and showed uncertainty to users, so predictions stay honest.
- Built the Delhi Smog Clock, the pollution heatmap and the Running Companion. Helped with AWS deployment, IAM, backend integration and live-data testing.

### Suriya · Routing and geospatial engineering ([@Suriya928](https://github.com/Suriya928))

Knowing where pollution pools only helps if the app can turn that into a route you can actually follow on real streets. Suriya turned the estimates into journeys and tested whether cleaner routes are worth taking.

- Integrated openrouteservice for real walking, running and cycling paths on the road network.
- Split each route into normalized segments, so the model scores pollution stretch by stretch instead of flattening the whole trip into one number.
- Built pollution-aware route ranking and arrival-deadline planning, which weighs lower exposure against real travel-time limits.
- Built Mystery Run, which generates and optimizes loop routes for runners who want to start and finish at the same spot.
- Benchmarked alternative routes on 10 real Delhi trips to measure the trade-off between extra travel time and lower exposure.

### Yogeswar · Backend engineering and AWS architecture ([@yogeswar007-coder](https://github.com/yogeswar007-coder))

An app stalls if every tap calls external air and routing APIs directly. Yogeswar designed the AWS backbone that connects the parts and keeps data ready to serve.

- Built the backend API that links the pollution model, the routing engine and the frontend, so each could evolve on its own and still fit together.
- Designed the serverless layer on AWS Lambda, API Gateway and DynamoDB to keep scaling simple and costs low.
- Set up hourly ingestion and caching with EventBridge Scheduler and DynamoDB, so user requests don't wait on outside providers.
- Wrote the AWS SAM / CloudFormation template, so the whole backend deploys repeatably without clicking through the console.
- Handled API reliability, recorded-data replay for consistent testing without live feeds, backend tests and production deployment.

### Aadithya · Frontend engineering and product design ([@thisisaadi123](https://github.com/thisisaadi123))

Nobody wants to read a PM2.5 equation to pick a route. Aadithya shaped the modelling and routing output into an app that makes sense at a glance, even if you know nothing about spatial modelling.

- Built the responsive frontend in React, TypeScript and MapLibre: interactive routes and maps, plus departure-time controls that show how exposure changes through the morning.
- Designed the route comparisons and visual breakdowns that show what you gain or lose in exposure with each option.
- Integrated Amazon Polly for spoken air briefings in English and Hindi, so the information doesn't depend on reading charts.
- Built School Walk Mode, the December Smog Calendar and indoor fitness discovery with Amazon Location Service, for days when staying inside is the better call.
- Contributed to Amplify hosting, CI, CloudWatch monitoring and X-Ray tracing.

## AI use

We used AI coding assistants, including Claude Code, while building this project. Every number in this README and in the app comes from our code, our experiments or the data providers above. None was written by an AI.
