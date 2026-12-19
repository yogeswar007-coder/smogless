# For M1 (air quality and exposure): what the frontend does with your numbers

From M4 (frontend), 19 Dec 2026, checked against `main` at `854efc5` (your idw-v2 engine). The frontend runs today on synthetic demo data and against M3's local API. Nothing below blocks you; it's what will make your model show up correctly and honestly in the demo.

## What people see from your work

| On screen | Comes from | Rule the frontend applies |
|---|---|---|
| "Breathe 9% less pollution" in the headline, "Breathe 10% more" on cards | `scores[].dose_ug` per route | README formula against the fastest route. Under 2% apart is a tie everywhere: never labelled "Less pollution", never suggested over the fastest. "How we estimate" says every percentage compares estimated PM2.5 breathed in. |
| "When to leave" strip (−7%, +3%, Best) | `dose_ug` for one route across the 8 departures | Each time is compared with the time the user picked. The lowest dose is marked "Best". |
| "Very poor air this morning" (footer) | Median of `stations[].pm25_ug_m3` in `/v1/context` | CPCB PM2.5 bands, value rounded first: Good ≤30, Satisfactory ≤60, Moderate ≤90, Poor ≤120, Very poor ≤250, Severe above. |
| Station markers on the map | `stations[]` (value, time, coordinates) | Same bands, shown as a colour strip next to the number. |
| "Rough estimate, few air stations nearby" | `scores[].quality == "limited"` | Shown on the card, or once under the headline if every route is limited. |
| "No pollution estimate" | `dose_ug: null` or `quality: "unavailable"` | Never shown as 0. If the fastest route has no dose, no percentage is calculated. |
| "Across 244 station-hours from …, the estimate was off by 34.37 µg/m³ on average (RMSE 45.86 µg/m³). This checks background PM2.5 at stations, not the air on a particular street." | `validation` in `/v1/context`: `sample_count`, `mae_ug_m3`, `rmse_ug_m3`, `time_range_utc` | Shown exactly as reported; no percentage. `validation: null` shows "We haven't tested these estimates against real stations yet." |
| "Very poor air this morning / Hourly readings from 15 air stations" | stations | The dialog says the AQI bands officially apply to 24-hour averages and are used on hourly readings as a rough guide. |

Users never see µg or µg/m³ in the panel, only percentages and bands, so your units only need to be consistent, not pretty.

## What I need from you, most important first

1. **Done from your 19 Dec handoff (please check the wording):**
   - **Departure date.** Live mode now asks for the first morning that's wholly after `anchor_utc` and inside `coverage_utc`, with room for a 2-hour trip. Your 16:00 IST case picks the next day. If the forecast is too short, it says so instead of sending the request. The strip shows the morning ("When to leave tomorrow"). Recorded mode uses `replay.date_local` and sends `replay_id` on both requests.
   - **Accuracy.** The "within about N%" line is gone. The dialog quotes `mae_ug_m3`, `rmse_ug_m3`, `sample_count` and the dates from `time_range_utc` as reported.
   - **Labels.** Percentages read as pollution breathed in. AQI bands carry the 24-hour caveat. Your data's own warnings appear under "Notes on this data" in the dialog.
   - **Checked on real data, 19 Dec:** your live ingest gave 15 stations (37–132 µg/m³). A real ORS comparison of India Gate → Lodhi Garden for 20 Dec scored all 24 route-departures. The fastest route was also the least polluted, every route was "limited", and 06:00 was the lowest time.
   - **Still missing on M4's machine:** `station_validation_v2.json`. The backend warns "The configured historical validation report is unavailable", so the live dialog says "not tested yet" until the file from your handoff zip is in `.local/air-feasibility/`.

2. **Your rule for `quality: "limited"`.** The demo fixtures use "furthest point of the route more than 2 km from a station". Tell me your real threshold and I'll match the wording.

3. **Breathing rates** as `modes[].breathing_rate_l_min` in context (via M3). Until then the frontend uses your README's walk 20 / run 50 / cycle 40 L/min.

4. **Keep `null` meaning "unknown".** Missing coverage must come through as `null` (or `quality: "unavailable"`), never 0 or a stale value.

## Two things to keep honest in the video

- The map now shows parks in green for finding your way. Our model does **not** lower estimates near trees, so nobody should say parks mean cleaner air.
- A uniform hourly multiplier changes every route alike. The strip's time differences are only as real as the hourly curve behind them, so please confirm in the video script whether the demo curve is synthetic or CAMS-anchored.

## Python version (fixed in this push)

`backend/air/assumptions.py` uses `int | str` type syntax, which needs Python 3.10 or later; on 3.9, 7 test modules failed to import. M4's push standardizes on **Python 3.12**, which matches your handoff and the Lambda template:
- `README.md`, `BACKEND.md`, `backend/README.md` and `docs/TEAM_HANDOFF.md` now say Python 3.12 (3.10 minimum).
- `backend/local.py` prints a clear warning on older Python. The synthetic demo still runs on 3.9.

Your code is unchanged. On 3.12 all 98 backend tests pass.

## How the demo numbers are made today

`frontend/scripts/make_fixtures.py` follows your method: IDW (p=2, nearest 5) at segment midpoints, at each segment's arrival time, dose = C × rate × duration. The stations and hourly curve are synthetic and labelled so on screen. Routes and walking times are real OSM router output. Your `score_route` now exists; once M2's routes land and M3 wires both into `/v1/compare`, these fixtures become a fallback for demos only.

## See it

```sh
cd frontend && npm install && npm run dev      # demo data, http://localhost:5173
```
Press "Try a sample trip", then "How we estimate" at the bottom of the panel to see the accuracy line.
