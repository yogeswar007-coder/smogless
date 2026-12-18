# Member 4 — Frontend, Product Experience & Demo
**Folder: frontend/ | Branch: feat/ui**
Read shared BreathRoute README and its API contract. Your role is not just making a pretty website: make the route/time trade-off instantly understandable.

## Mission
Build a map-first, mobile-friendly application for Arjun's winter run, where one screen shows routes, estimated exposure, time cost and data confidence. Build against mock JSON immediately; when M3 is ready, switch base URL without redesign.

## Tech stack and deliverables
React + TypeScript + Vite, MapLibre GL JS, CSS/Tailwind if already familiar, lightweight chart library or SVG/HTML for validation chart. M3 deploys via Amplify with your build instructions. Avoid custom design systems, state libraries, animations and login that consume the weekend.
- `src/api/client.ts` + shared types (from contract).
- `src/components/RouteMap.tsx`, `TripControls.tsx`, `RouteComparison.tsx`, `DepartureSlider.tsx`, `DataTrust.tsx` and validation chart.
- `src/fixtures/`: synthetic fixture clearly marked; actual recorded data through API.
- Responsive interface and three-minute demo script/video production with all members; public demo URL.
- Practical accessibility: keyboard input, clear focus, text labels alongside colors, readable contrast.

## Product flow, screen by screen
### 1. Main map (one primary screen, no separate landing page)
- Title “BreathRoute” and small subtitle “Compare estimated exposure, not just travel time.”
- Show Delhi pilot area and attribution. Pick start + destination by map click/pin or a short list of preconfigured public demo landmarks; allow clearing/changing both. Constrain to pilot region and prevent identical endpoints.
- Walk / Run / Cycle control; hide/disable cycle until M2 verifies profile. Default run.
- “Compare routes” action. Avoid geocoding initially; only add if existing service terms/key permit.
- Show valid route LineStrings in MapLibre: fastest blue, lower estimated dose green/teal, remaining alternatives muted. Distinct line style and labels, not only color. Fit bounds on results; don't reset map when slider moves. If fastest == lowest dose, one shared label and line. Add selected-route click/highlight and station markers with measured values/time.
- Optional grid layer: only use M1's precomputed estimated background values, with legend and “modelled estimate” label. Do not render invented fine-resolution street-level heatmaps or blur station data into a measurement claim. Show stations alone if grid is unavailable.

### 2. Route cards and slider
- Show selected departure time in IST; slider 06:00–09:30, steps of 30 min for available options. On first compare fetch one payload; slider updates selected option locally without network calls.
- Two comparison cards: Fastest, Lowest estimated dose. Values: duration (minutes), distance (km), estimated inhaled mass (µg), estimated mean PM2.5 (µg/m³). Explain in one short line: “+4 min · X% lower estimated dose” **only calculated from actual available scores**. Keep decimals modest; never fabricate a target result.
- If same route wins: “Fastest also has the lowest estimate among these routes.” If one valid route: “No alternative returned.” If comparison missing: “Not enough data for exposure ranking.” If only some candidates have estimates, state that candidate coverage is incomplete.
- Small chart/table comparing estimated dose by departure slot for the same candidates, if all core features done. Rank may remain unchanged across time; do not animate a fake recommendation flip.
- Show “lower estimated dose,” never “safe,” “healthy route,” or medical claims. If air quality poor, remind users estimates don't guarantee safety and refer to official advisories.

### 3. Trust panel
- Live / Recorded replay / Synthetic demo prominent badge, never hidden in footer. Provide recorded-day picker for verified replay IDs. Display recorded date and selected hour, measurement age, model version, station distance, number of stations and quality flags. Never use system time as measurement time.
- Explain how estimated dose is calculated: concentration × assumed breathing volume × travel time; show assumed mode rate and road modifiers/sensitivity notes supplied by M1.
- Plot observed vs held-out predicted station concentration or actual error bars/MAE/RMSE report using M1 validation JSON. Show sample count and validation time; label “station interpolation error; not street-level dose validation.” If unavailable use “Validation pending,” not illustrative numbers disguised as measurements.
- Data and map attribution visible; link to OpenAQ, Open-Meteo/CAMS, ORS and OpenStreetMap according to applicable terms. Use a permissible tile provider; MapLibre is renderer, not a free tile service. Test deployment and attribution.

## Development sequence
1. Bootstrap with your preferred stable Vite template after agreeing versions. Install MapLibre and CSS. Render map and demo fixture. Mock API types with actual contract field names, not ad hoc camelCase variants. Keep core app usable on a laptop and mobile.
2. Implement input selection, local fixture rendering and clear loading/error states. Use abort controller or request ID to ignore stale response; changing mode/endpoint invalidates scores and triggers explicit compare. Slider never changes route geometries.
3. Connect M3 API using `VITE_API_BASE_URL` (public URL only, no provider secret). Fetch context and compare; handle 400/422/429/502/503 with clear recovery text. Prefer an explicit “Replay demo” button to hidden fallback. Mark source mode correctly.
4. Build trust and benchmark panels, chart only actual data. Add clear legend, route-selection focus, responsive cards and concise copy. Test with M1/M2.
5. Give M3 build/start commands and configure Amplify frontend root. Run production build locally and test deployed URL; check CORS, console errors, map tiles, source attribution, replay and empty states.

## UI sketch
```
BreathRoute                  [Recorded replay · date]
[Start] [Destination]   [Walk | Run | Cycle] [Compare]
+------------------------------------------------+
|             Map: routes / stations             |
|        fastest + lower estimated dose          |
| legend                station info / timestamp |
+------------------------------------------------+
Departure 7:00 AM    06:00 -----|------ 09:30
Fastest                     Lowest estimated dose
18 min / ... µg             22 min / ... µg
Actual detour and estimated dose comparison
[Data quality & assumptions] [Station validation]
Sources / attribution
```
The above values are layout placeholders only. Production displays actual API results or unavailable status.

## Acceptance tests
- [ ] Start/end changes, mode selection and compare button work; user can't query invalid coordinates.
- [ ] Real mode-appropriate route geometry and station markers render, plus attribution.
- [ ] Timeline changes route cards and selection without API calls; shows IST and correct date.
- [ ] No data, no routes, identical winners, limited data, single route, loading and provider failure handled.
- [ ] Display source provenance, timestamp, uncertainty and mode rate; validation chart uses report count/units.
- [ ] Responsive, no clipping; accessible labels and legible contrast; deployed app works on fresh browser.
- [ ] Replay is clearly recorded/synthetic, not live; no “safe route” or invented metrics.
- [ ] Build succeeds and AWS endpoint works before recording.

## Demo leadership
Prepare a 2:45 script:
0:00–0:20 Arjun's problem: route and departure trade-off, not a static AQI dashboard.
0:20–1:20 Start/end, candidate routes, exact actual model-based comparison, time slider and any observed rank change.
1:20–1:50 Trust panel, actual holdout validation, assumptions; if no rank change highlight time impact honestly.
1:50–2:25 M3 briefly shows AWS workflow and logs/live endpoint; M1/M2 provide concise technical explanation.
2:25–2:45 Outcome, benchmark if available, limitations. Avoid slides-heavy video.
Choose a recorded real case after M1/M2 verify it; have a labelled synthetic backup for a flaky external API. Verify video/repo/demo links in incognito. No API keys or personal data in recording.

## Coordination and milestones
Fri first 90 min: map bootstrapped and fixture agreed. Fri 8 PM: map and route cards with mock data. Fri 11 PM: connect local backend and slider. Sat noon: real deployed backend context/compare, robust states. Sat 6 PM: trust panel, validation and polished UX; record draft. Sun noon: rehearse, fix blockers only. Sun 5 PM: final video and submission links.
**Learning target:** explain geospatial rendering, GeoJSON, client/server state separation, asynchronous request race handling, time-series UI, trust communication, responsive UI and production deployment.
