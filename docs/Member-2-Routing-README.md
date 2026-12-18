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
