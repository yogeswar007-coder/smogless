# Member 2 — Routing, Geometry & Candidate Optimisation
**Folder: backend/routing/ | Branch: feat/routing**
Read shared BreathRoute README first; use its normalized route interface.

## Mission
Generate feasible mode-aware route alternatives and turn their geometry into segment data for exposure scoring. Compare candidates fairly; no need to build a city-scale graph engine. Engineering question: can a slightly slower route minimize estimated inhaled mass among the available alternatives?

## Deliverables
- `provider.py`: OpenRouteService adapter + fixture adapter.
- `segments.py`: normalized geometry, road class, duration allocation and validation.
- `rank.py`: fastest/lowest dose ranking and deltas, with missing-data behavior.
- `tests/`: known geometry/waytype fixtures, route degeneracy and dose comparison.
- Benchmark cases and recorded route geometries to M3/M4.

## Step-by-step
### 1. Check data and routing access (first 90 min)
- Agree one compact Delhi pilot zone (e.g., choose a central/south Delhi neighborhood after M1 confirms nearby station coverage). Save bbox and 3–5 interesting public endpoints, not home addresses.
- Create ORS API key; use **current api.heigit.org** host. Old api.openrouteservice.org is deprecated. Verify exact directions URL/path against current portal/docs, authentication, quotas, mode and alternatives behavior. Use GeoJSON directions format, `foot-walking` for walk/run and `cycling-regular` for cycle. Test accessibility and route geometries; do not use a car-only route for pedestrians.
- Request alternate routes (up to published limit of 3, actual count may be smaller) and extra info `waytype` if supported. Log actual provider response shapes; do not guess field locations.
- If alternatives not returned, try a different legitimate pair, or generate valid candidate routes through agreed public waypoints using same profile. Deduplicate strongly overlapping/identical routes, show actual number. If only one, show one and no “improvement.” Do not draw fictional paths.

Official links: [host migration](https://ask.openrouteservice.org/t/reducing-the-quota-of-deprecated-api-api-openrouteservice-org/8013), [API restrictions](https://giscience.github.io/openrouteservice/hosted-api-restrictions), [waytype](https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/extra-info/waytype), [extra-info index ranges](https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/extra-info/).

### 2. Normalize route data
Implement `get_candidate_routes(start, end, mode)` → array per shared contract:
- Stable route_id based on candidate geometry/profile; LineString GeoJSON lon/lat; total length m and duration s.
- Split into edges at geometry vertices and optionally subdivide long edges (e.g. ≤100 m) for spatial sampling. Use Haversine or equivalent metric distance, not degrees.
- Apply ORS extras waytype intervals to original geometry indices before subdividing. Verify index range semantics on real response. Use major for primary/trunk/motorway-like classes, road for secondary/tertiary, street for residential/service, path for footway/cycleway/path; unknown otherwise. Type does not imply traffic intensity.
- Allocate per-segment duration from available provider step/segment durations; proportional-by-length fallback explicitly documented. Reconcile totals to provider duration; no zero-duration artifacts. Mode-specific duration: walk/cycle provider times; run uses walking-access geometry with explicit configurable pace (e.g. 8 km/h illustrative), preserve same geometry when recomputing. Do not claim real training pace.
- Segment contract: midpoint [lon,lat], length_m, duration_s, road_class. M1 needs cumulative timing and valid classes; ensure all durations nonnegative, finite and sums match route totals.
- If waytype unavailable, unknown and factor 1. Do not assign invented OSM classes.
- Store reusable provider route response fixtures subject to provider terms. Include date/provider/profile/source metadata and OSM acknowledgement in UI/docs.

### 3. Build candidate ranking
M1 calculates dose. M3 calls both modules; work with M3 to define rank helper input:
```python
rank_candidates(routes, scores)  # scores matched by route_id
```
Fastest route = minimum duration; lowest dose = smallest valid model dose. Use deterministic tie-break duration then route_id; optionally show “similar” for very small differences (agree on display threshold, not statistical significance). If fastest dose missing, don't calculate percent reduction; don't show unavailable as zero. Difference = 100*(fastest_dose - selected_dose)/fastest_dose if fastest_dose>0. Detour = selected time minus fastest time.
No new shortest-path implementation — cite ORS sourcing. Our novelty is exposure-based rescoring over routes. Optional Pareto view (time vs dose) only if core passes; avoid weighted arbitrary optimization.

### 4. Benchmark and robustness
Pre-register at least 10 endpoint pairs in coverage before testing, not just one successful example. Evaluate each across available slider times, record actual candidates, all estimates, time deltas, actual route differences, unavailable cases. Compare fastest vs lowest predicted-dose path; report model-based improvement, not real inhaled measurements. Include cases where routes coincide. Test sensitivity with M1.
A recorded real demo pair can be selected after benchmark; label replay, date, source, and no manufactured results. If rankings remain same, highlight changing estimated dose and actual trade-offs.

## Acceptance tests
- [ ] Real walking profile produces usable geometry; cycling only enabled after verified.
- [ ] No car-only paths; mode-specific travel times; run speed disclosed.
- [ ] Coordinates lon/lat and units pass tests (include 1 known short segment).
- [ ] Segment durations/distances sum to route values; waytype mapped correctly using fixture.
- [ ] Stable IDs and duplicate handling.
- [ ] Correct tie, zero baseline, missing score, one-route case and no-route errors.
- [ ] Route candidates fetched once for all departure times, not 8 times.
- [ ] Provider timeout/429 handled by M3; never use a recorded route as live without label.
- [ ] Test an example where fastest and lowest dose genuinely differ on fixture; not a real claim.

## Coordination and milestones
Fri first 90 min: working route request and feasibility to all. Fri 8 PM: normalized routes/segments and fixture to M1/M3/M4. Fri 11 PM: ranking integrated. Sat noon: mode coverage, dedup, fallbacks. Sat 6 PM: real benchmark with M1, demo pairing to M4. Sun: review routing claims in video.
**Learning target:** explain graph-based routing vs candidate reranking, coordinate systems, geometry sampling, route access profiles, time/exposure trade-offs and how algorithm correctness is tested.

## Integration checkpoint — 19 Dec 2026

The routing modules are merged into main. M2 reported verification with the HeiGIT API, including three running alternatives from Lodhi Garden to India Gate. Two of eight reported Delhi probes returned truncated waytype arrays on an alternative. The normalization fallback marks the affected route's road classes as unknown. The v2 exposure baseline applies factor one to all road classes. Running routes now carry `run_speed_km_h` in their normalized data so M3 can forward the actual assumed pace.

The new `backend/routing/benchmark.py` runner fixes ten public landmark pairs in `PAIRS` before the new ORS requests. This is a new independent plan because the original teammate benchmark pair list was unavailable in the checkout. The runner requests candidates once per pair, calculates all eight departures using the same measured snapshot and reports every attempted case, candidate count, incomplete slot, estimate quality, and comparable departure. It records snapped endpoint distances, unknown road length fractions and route provenance. Running sensitivity at 6 and 10 km/h reuses the same geometry and holds breathing rate fixed, isolating model timing effects. It cannot establish the physiological effect of running faster.

From the repository root with the Python 3.12 environment active, load `.env` as described in the shared README and run:

```bash
PYTHONPATH=backend python -m routing.benchmark \
  .local/air-feasibility/recorded_snapshot_v2.json \
  .local/air-feasibility/m2_ors_run_benchmark.json --date-local 2026-12-17
```

The actual routes are retrieved at execution time. The pollution fields are the historical December 17 measurements. Keep the reports local pending applicable data terms. For an explicit offline check, add `--saved-osm-dir frontend/scripts/osm-foot-routes` and choose a different output filename. It evaluates the two saved OSRM foot trips only, using their original Dec 18 retrieval date and source attribution. Select `--mode walk` to retain provider walking durations. A live cycling smoke test is recorded below.

### Verified recorded-route results

| Trip | Candidates | Walk estimates | Run estimates |
|---|---:|---:|---:|
| India Gate → Lodhi Garden | 3 | 24/24 | 24/24 |
| Khan Market → Safdarjung's Tomb | 2 | 16/16 | 16/16 |

All 80 baseline estimates are available with limited spatial support. Across 32 comparable departures, the fastest candidate also has the lowest estimated dose (0% reduction). The 8 km/h India Gate → Lodhi Garden fastest route is 3.018 km and 22.6 min. The estimated dose is 130.6 µg at 06:00 IST and 141.6 µg at 09:30 IST. At the same 06:00 departure, hypothetical running paces of 6 and 10 km/h yield 174.0 and 104.5 µg with the fixed 50 L/min breathing assumption. All 80 additional sensitivity estimates are available and all 32 sensitivity comparisons retain the fastest candidate. The maximum snapped endpoint distance across the two trips is about 27 m. These are model estimates using measured pollution and real saved geometry from different capture dates. Station-level validation and this comparison provide no direct measurement of route-level inhalation.

The reports are `.local/air-feasibility/m2_saved_osm_run_benchmark.json` and `m2_saved_osm_walk_benchmark.json`. A prepared local measured replay bundle uses the three India Gate running paths, original source/retrieval metadata and the complete M1 snapshot. Regenerate it after scoring with:

```bash
PYTHONPATH=backend python -m routing.replay_bundle \
  .local/air-feasibility/recorded_snapshot_v2.json \
  .local/air-feasibility/m2_saved_osm_run_benchmark.json \
  .local/air-feasibility/m2_recorded_osm_india_lodhi_run.json \
  --pair india-gate lodhi-garden --replay-id dec17-india-lodhi-run-osrm
```

The bundle uses actual M1 model scoring at request time. M3 needs to support the historical retrieval delay and null forecast issuance before importing it. M4 needs the recorded trip/date and replay ID from the API catalog. The local backend suite passes 119 tests. The frontend team retains ownership of its source files.

### Real ORS benchmark — 19 Dec

The configured key authenticated with the official HeiGIT host. The fixed benchmark ran from 13:35:58 to 13:36:46 UTC on Dec 19, using the same measured Dec 17 snapshot for all pairs, 8 km/h, 50 L/min and road factors of one. Each row has eight departures from 06:00 to 09:30 IST.

| Trip | Candidates | Available estimates | Maximum estimated reduction |
|---|---:|---:|---:|
| India Gate → Lodhi Garden | 3 | 24/24 | 0% |
| Khan Market → Safdarjung's Tomb | 3 | 24/24 | 0.85% |
| Lodhi Garden → India Gate | 3 | 24/24 | 0% |
| India Gate → Humayun's Tomb | 3 | 24/24 | 0% |
| India Gate → Khan Market | 3 | 24/24 | 0% |
| Khan Market → JLN Stadium | 3 | 24/24 | 0% |
| Lodhi Garden → Humayun's Tomb | 2 | 16/16 | 0% |
| JLN Stadium → Safdarjung's Tomb | 3 | 24/24 | 0% |
| Humayun's Tomb → Khan Market | 3 | 24/24 | 0% |
| Safdarjung's Tomb → India Gate | 3 | 24/24 | 0% |
| Total | 29 | 232/232 | 0.85% |

All estimates are limited. There were 80 comparable departure slots, 7 with a different minimum-dose route and 73 where fastest is also minimum-dose. Mean estimated reduction across all 80 is 0.042%. All differences fall below M4's 2% similarity threshold. For Khan Market → Safdarjung's Tomb at 09:00 IST, the fastest candidate covers 2.441 km in 1098.36 s, estimated dose 97.38 µg; the minimum-dose candidate covers 2.473 km in 1112.94 s, estimated dose 96.56 µg. The 14.58 s detour yields a 0.85% modeled reduction. Illustrative 6 and 10 km/h sensitivity runs each returned all 232 estimates and 7 different minimum-dose candidates, with maxima 0.83% and 0.86%. Fixed breathing rate isolates timing effects. One 5.439 km Lodhi Garden → Humayun's Tomb alternative is entirely unknown road class, so no road-specific inference should be made. Maximum observed endpoint snap is 161.4 m at JLN Stadium; retain actual snapped geometry and show endpoints accordingly.

For a primary replay, use Lodhi Garden → India Gate at 8 km/h, where the fastest candidate's estimated dose increases from 130.92 µg at 06:00 to 141.31 µg at 09:30. The relative increase is about 7.9%; this is a modeled time-of-day comparison on the historical day. The alternate Khan Market replay illustrates the small difference between candidate routes. Actual paths were retrieved Dec 19, separately from Dec 17 measurements. The station validation does not establish route-level dose accuracy.

| Local artifact under `.local/air-feasibility/` | Use |
|---|---|
| `m2_ors_run_benchmark.json` | Complete 10-pair report, real normalized geometry, per-slot scores, sensitivity and provenance |
| `m2_recorded_ors_lodhi_india_run.json` | Primary replay, `dec17-lodhi-india-run-ors` |
| `m2_recorded_ors_khan_safdarjung_run.json` | Near-tie replay, `dec17-khan-safdarjung-run-ors` |
| `m2_live_compare_modes.json` | Actual live HTTP handler responses for all three modes |

The existing live backend HTTP handler also accepted Lodhi Garden → India Gate for Dec 20 with the actual fresh Dec 19 air snapshot and real ORS calls. Walk and run each yielded 3 candidates and 24/24 available scores; cycle yielded 1 candidate and 8/8 available scores. All three returned HTTP 200. The repeat run request returned HTTP 200 and `X-Route-Cache: HIT`. Cycling has been verified for this one trip; general cycling coverage has not been evaluated. The frontend may retain its current cycling availability policy until M4 reviews the result. The primary and near-tie replay bundles are ready for M3's measured-only import fix. M3 still needs to forward running pace in compare assumptions and announce supported date and replay selection to M4.
