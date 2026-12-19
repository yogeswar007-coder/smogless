# For M2 (routing): what the frontend needs from your routes

From M4 (frontend), 19 Dec 2026. `routing/provider.py` and `routing/rank.py` aren't in the repo yet, so the app runs on saved OSM router output. Everything below is about making the real routes slot in cleanly.

## What we checked: walking times against Google Maps

Same start and end coordinates, walking:

| Trip | OSM foot router | Google Maps |
|---|---|---|
| India Gate → Lodhi Garden | 3.0 km, 40 min | 3.1 km, 42 min |
| Safdarjung's Tomb → Khan Market | 2.5 km, 34 min | 2.6 km, 36 min |
| Khan Market → JLN Stadium | 3.15 km, 42 min | 2.9 km, 41 min |

An OSM-based router lands within about 2 minutes of Google. Google is slightly slower because it assumes about 4.2–4.4 km/h with crossings, against about 4.5 km/h. So **use the provider's walking duration as is; don't replace it with a typed pace.**

## What I need from you, most important first

1. **Walking minutes from the provider, per segment.** ORS `foot-walking` durations, allocated to segments and summing to the route total (your README already says this). Distance ÷ assumed speed is the fallback only, and should be documented when it's used.

2. **Running: same geometry, stated pace, and say the pace in the payload.** Put the pace in the compare response so the UI can quote it:
   ```json
   "assumptions": { "breathing_rate_l_min": 50, "run_speed_km_h": 8, "road_factors_version": "…" }
   ```
   The frontend shows "Running times assume an easy 8 km/h pace." using that number. If it's missing, the line drops the number instead of guessing.

3. **Geometry that starts and ends at the requested points.** The "Directions in Google Maps" button uses the route's first and last coordinates, plus three points along it (at ¼, ½ and ¾ of the length), so Google follows our route. A route that starts 300 m away sends people to the wrong place. Coordinates are `[lon, lat]`.

4. **2–3 genuinely different routes, deduplicated.** The UI shows one card per route. The demo generator drops candidates within 3% of another's length; use whatever rule you prefer, but don't send near-identical lines.

5. **Optional, and a real improvement: a route label like `"via Lodhi Rd"`.** Cards currently say "Another route" twice when there are two alternatives. ORS step names can give a main road. If you add `routes[].label`, I'll show it.

## Ranking rules the frontend already applies (please keep them the same)

- Fastest = minimum `duration_s`; ties broken by `route_id`.
- Percentage = `100 × (fastest_dose − candidate_dose) ÷ fastest_dose`, only when `fastest_dose > 0`.
- Under 2% apart is "about the same", never a win.
- A null dose is never ranked and never shown as 0.

## Reference implementation for the demo data

`frontend/scripts/make_fixtures.py --fetch` asks the public FOSSGIS OSRM foot router (`routing.openstreetmap.de`) for alternatives plus one "via" candidate, keeps its per-stretch `annotations.duration`, and saves the raw answers in `frontend/scripts/osm-foot-routes/`. Two trips are saved: India Gate → Lodhi Garden (3 routes) and Khan Market → Safdarjung's Tomb (2 routes). Use them as fixtures for your benchmark if helpful. Production should use ORS as your README says; OSRM's public server is for demos only.

## See it

```sh
cd frontend && npm install && npm run dev      # http://localhost:5173
```
Try the second trip: `http://localhost:5173/?start=khan-market&end=safdarjung-tomb&mode=walk`. Switch Walk/Run to see the pace line under "Directions in Google Maps".
