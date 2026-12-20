# BreathRoute judging and demo guide

## Open the application

- [Live Delhi planner (Lodhi Garden to India Gate, running)](https://smogless.amplify.app/?data=live&start=lodhi-garden&end=india-gate&mode=run)
- [Bundled synthetic demo (India Gate to Lodhi Garden)](https://smogless.amplify.app/?data=synthetic&bundled=1&start=india-gate&end=lodhi-garden&mode=run)
- [Public live air context](https://lyosxc9jrb.execute-api.ap-south-1.amazonaws.com/v1/context?data_mode=live)

The live planner compares legal candidate routes within our central Delhi pilot. It uses measured PM2.5 station observations and a regional forecast to estimate inhaled PM2.5 dose along a trip. Every estimate depends on the available stations, forecast and assumed breathing rate. Arrival times are estimates derived from route durations.

## Three-minute demo

| Time | Show and explain |
|---|---|
| 0:00–0:25 | Start with a runner who needs to arrive before 08:00 IST. Route duration and pollution concentrations both affect inhaled dose. |
| 0:25–1:10 | Open the live trip. Choose Run, compare alternatives, then select an arrival deadline of 08:00. Apply the recommendation and show the departure strip, route map, estimated arrival and dose. Read the current values displayed by the application. |
| 1:10–1:50 | Expand the exposure details. Explain inverse-distance weighting, the forecast ratio, segment midpoint integration, station coverage and the illustrative breathing rate. Show the actual historical station-holdout MAE and RMSE. |
| 1:50–2:30 | Walk through the [architecture diagram](TEAM_SPEC.md#4-architecture-and-flow). EventBridge schedules Lambda ingestion, DynamoDB stores normalized snapshots and cached routes, API Gateway and Lambda score routes, Amazon Location finds places, and Amplify hosts the frontend. CloudWatch records refresh and request outcomes. |
| 2:30–3:00 | Show the observed benchmark and the limitations below. The arrival planner can reduce estimated exposure by changing the departure time, even when the fastest route also has the lowest estimated dose. |

## Evidence from actual experiments

| Experiment | Result |
|---|---|
| Historical spatial validation, Dec 17–18 | 244 successful station-hour folds out of 248 eligible; 8 held-out stations; MAE 34.37 µg/m³ and RMSE 45.86 µg/m³. |
| Fixed separate-date validation, Dec 16 | On 163 matched folds, the monitoring-buffer configuration reduced MAE from 34.26 to 31.46 and RMSE from 47.61 to 41.43 µg/m³. |
| Ten-pair running-route benchmark, measured Dec 17 background and ORS routes retrieved Dec 19 | 29 candidates; 232/232 usable route/departure estimates, all limited quality; 7/80 departure comparisons had a different minimum-dose route from the fastest, with maximum estimated reduction 0.85%. |
| Road-class sensitivity on the same benchmark | Major/road multipliers of 1.10/1.05 and 1.20/1.10 changed zero selected lowest-dose routes relative to the baseline. The production model uses multiplier 1. |
| Historical forecast check, Dec 20 06:00–10:00 IST | 80/80 matched station-hours, 16 sites. Forecast MAE 64.76 µg/m³ versus 60.06 for constant concentration; forecast performed better during the first two evaluated hours and worse overall on this morning. |
| Live AWS forecast case checked Dec 20 at 12:59 IST | Lodhi Garden → India Gate, running Dec 21, arrive by 08:00. Of 12 feasible scored combinations, the recommended 06:00 departure had estimated arrival 06:22:39 and 257.80 µg dose. The latest scored departure at 07:30 had 288.51 µg estimated dose, a 10.64% estimated difference. The current website may return different results after a refresh. |

The station holdout evaluation measures background spatial interpolation error at aligned hourly observations. The forecast scorecard separately evaluates temporal estimates at known stations for one captured forecast. Route-level inhalation accuracy remains unvalidated. The benchmark reports estimated dose differences over the returned candidates, with sparse monitoring and illustrative breathing rates. These figures do not establish health benefits or exact street-level exposure.

## Public API acceptance checks (Dec 20)

| Check | Observed outcome |
|---|---|
| Live context | HTTP 200; 15 monitoring sites and 244 historical validation folds in the sampled refresh. |
| Lodhi Garden → India Gate, walk | HTTP 200; 3 routes, 24/24 usable estimates, 18 arrival deadlines. |
| Same trip, run | HTTP 200; 3 routes, 24/24 usable estimates, 17 arrival deadlines. |
| Same trip, cycle | HTTP 200; 1 route, 8/8 usable estimates, 16 arrival deadlines. |
| Khan Market → Safdarjung's Tomb, cycle | HTTP 200; 3 routes, 24/24 usable estimates. |
| Invalid locations, identical endpoints, bad mode, bad date, past date | Typed HTTP 400/422 errors. |
| Synthetic standard, one route, partial scores, no scores | HTTP 200 with expected availability and explicit no-feasible-score result when all scores are missing. |
| Synthetic no routes / quota | HTTP 422 `no_routes` / HTTP 429 `quota`. |

All 56 estimates for the first live trip across the three modes had limited spatial quality. Every recommendation tested met its estimated arrival deadline. A single available route is a valid comparison case. The synthetic scenarios deliberately simulate errors without exhausting live-provider quotas.

## Fallback and submission checklist

- Use the bundled demo link when live providers or the scoring API are unavailable. It loads real saved OSM walking geometry, illustrative running times and openly labelled synthetic air values without calling the scoring API. Loading the website and map tiles still requires connectivity. The existing live trip is never silently converted to synthetic figures.
- The measured Dec 17 replay is reproducible locally. Its CPCB station licence metadata lacks explicit redistribution terms, so it remains outside the public build while the team confirms provider permissions.
- Verify the final Amplify production deployment commit, live trip, synthetic demo, arrival planner, validation details, walking/running/cycling selection, and error state before recording.
- Record the actual values and dates displayed. Include the repository and public URL, architecture, provider attribution, assumptions and required AI-use disclosure in the submission. Check the official hackathon submission requirements.

Sources: [OpenAQ](https://openaq.org/) (CPCB and AirNow source observations), [Open-Meteo Air Quality API](https://open-meteo.com/en/docs/air-quality-api) (CAMS Global), [openrouteservice](https://openrouteservice.org/), [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), [Amazon Location Service](https://aws.amazon.com/location/). See the [M1 progress log](Member-1-Progress.md) for experiment provenance and test details.
