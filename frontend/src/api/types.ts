/**
 * API contract types, mirroring the shared BreathRoute README (section 5).
 *
 * Field names stay snake_case exactly as the backend sends them, so a
 * mismatch shows up as a type error, not as a silent `undefined`.
 * Units are in the names: _m metres, _s seconds, _ug micrograms,
 * _ug_m3 µg/m³, _l_min litres per minute. All times are ISO 8601 UTC.
 * `null` always means "not available", never zero.
 */

/** GeoJSON order: [longitude, latitude], WGS84. */
export type LonLat = [number, number];

export type Mode = "walk" | "run" | "cycle";

export type TripType = "point_to_point" | "loop";

/** Exactly one of these describes where the numbers on screen came from. */
export type DataMode = "live" | "recorded" | "synthetic";

export type Quality = "adequate" | "limited" | "unavailable";

export type RoadClass = "major" | "road" | "street" | "path" | "unknown";

export interface LineString {
  type: "LineString";
  coordinates: LonLat[];
}

// ---------------------------------------------------------------------------
// POST /v1/compare
// ---------------------------------------------------------------------------

export interface CompareRequest {
  start: LonLat;
  /** Required for point-to-point trips; omitted (or equal to start) for round trips. */
  end?: LonLat;
  /** Defaults to "point_to_point" on the backend. */
  trip_type?: TripType;
  /** Target round-trip length in metres (1000–10000); required when trip_type is "loop". */
  target_distance_m?: number;
  /** Optional integer base seed (0–1000000) to generate a new deterministic loop set. */
  loop_seed?: number;
  mode: Mode;
  date_local: string; // YYYY-MM-DD in IST
  start_time_local?: string; // HH:MM in IST; live comparisons only
  data_mode: DataMode;
  replay_id?: string;
  /** Request precomputed 15-minute arrival deadlines with the normal comparison. */
  include_arrival_plans?: boolean;
  /** M3's synthetic test scenarios (standard, single, partial, unavailable, no_routes, quota). Synthetic mode only. */
  scenario?: string;
}

export interface Route {
  route_id: string;
  geometry: LineString;
  distance_m: number;
  duration_s: number;
}

export interface RouteScore {
  route_id: string;
  dose_ug: number | null;
  mean_pm25_ug_m3: number | null;
  nearest_station_m: number | null;
  max_nearest_station_m: number | null;
  quality: Quality;
  notes: string[];
  /**
   * Proposed optional extension (see handoff/FOR-M3-backend.md): modelled PM2.5 per
   * segment, in route order, for drawing exposure along the line.
   */
  segment_pm25_ug_m3?: (number | null)[];
}

export interface DepartureOption {
  departure_utc: string;
  scores: RouteScore[];
  fastest_route_id: string | null;
  lowest_dose_route_id: string | null;
}

export interface ArrivalChoice {
  route_id: string;
  departure_utc: string;
  arrival_utc: string;
  duration_s: number;
  dose_ug: number;
  slack_s: number;
}

export interface ArrivalPlan {
  arrival_deadline_utc: string;
  feasible_count: number;
  scored_feasible_count: number;
  recommended: ArrivalChoice | null;
  latest_feasible: ArrivalChoice | null;
  reduction_vs_latest_pct: number | null;
  similar_to_latest: boolean;
  reason: "no_feasible_scores" | "no_feasible_departure" | null;
}

export interface OptimizedDepartureChoice {
  route_id: string;
  departure_utc: string;
  arrival_utc: string;
  distance_m: number | null;
  duration_s: number;
  dose_ug: number;
  mean_pm25_ug_m3: number | null;
}

export interface OptimizedDeparture {
  recommended: OptimizedDepartureChoice | null;
  earliest_best: OptimizedDepartureChoice | null;
  reduction_vs_earliest_pct: number | null;
  similar_to_earliest: boolean;
  reason: "no_scores" | null;
}

export interface CompareResponse {
  request_id: string;
  snapshot_id: string;
  data_mode: DataMode;
  trip_type?: TripType;
  target_distance_m?: number;
  loop_seed?: number;
  optimized_departure?: OptimizedDeparture;
  anchor_utc: string;
  generated_at_utc: string;
  model_version: string;
  routes: Route[];
  options: DepartureOption[];
  arrival_plans?: ArrivalPlan[];
  assumptions: {
    breathing_rate_l_min: number;
    road_factors_version: string;
    [key: string]: unknown;
  };
  warnings: string[];
}

// ---------------------------------------------------------------------------
// GET /v1/context
// The shared README lists what context returns but not its exact shape.
// This is our proposal (handoff/FOR-M3-backend.md); M3 confirms or amends it.
// ---------------------------------------------------------------------------

export interface Station {
  station_id: string;
  name: string;
  lon: number;
  lat: number;
  pm25_ug_m3: number | null;
  observed_at_utc: string;
  /** Not sent by M3's API yet; shown when present. */
  provider?: string;
}

export interface Landmark {
  id: string;
  name: string;
  coord: LonLat;
}

/** One result from GET /v1/places (Amazon Location Service, via M3's API). */
export interface Place {
  id: string;
  name: string;
  address: string;
  coord: LonLat;
}

/** An indoor place to exercise, from GET /v1/places/nearby. `kind` is a plain name: "Gym", "Badminton"… */
export interface IndoorPlace extends Place {
  kind: string;
}

export interface ModeInfo {
  mode: Mode;
  available: boolean;
  breathing_rate_l_min: number;
  /** Shown when unavailable, or to disclose an assumption (e.g. run pace). */
  note: string | null;
}

export interface ReplayInfo {
  replay_id: string;
  date_local: string;
  label: string;
}

export interface ValidationRow {
  station_id: string;
  time_utc: string;
  observed: number;
  predicted: number;
  /** idw-v2: coverage of the held-out prediction. */
  quality?: string;
}
/** M1's station hold-out report. idw-v2 adds time_range_utc and baselines; older fields stay optional. */
export interface ValidationReport {
  method?: string;
  model_version?: string;
  sample_count: number;
  station_count: number;
  mae_ug_m3: number | null;
  rmse_ug_m3: number | null;
  baseline_method?: string | null;
  baseline_mae_ug_m3?: number | null;
  /** [first, last] station-hour tested, UTC. */
  time_range_utc?: [string, string] | null;
  generated_at_utc?: string;
  evaluated_at_utc?: string;
  rows: ValidationRow[];
}

export interface ForecastScorecard {
  forecast_captured_at_utc: string;
  time_range_utc: [string, string];
  sample_count: number;
  eligible_count: number;
  station_count: number;
  mae_ug_m3: number;
  rmse_ug_m3: number;
  /** Average signed error: positive means the forecast predicted more smog than measured. */
  bias_ug_m3?: number;
  persistence: { mae_ug_m3: number; rmse_ug_m3: number };
  hours: { time_utc: string; lead_hours: number; sample_count: number; mae_ug_m3: number | null; persistence: { mae_ug_m3: number | null } }[];
}

export interface Source {
  name: string;
  /** Null when the API names a source we have no link for. */
  url: string | null;
  role: string;
}

export interface ContextResponse {
  request_id: string;
  snapshot_id: string;
  data_mode: DataMode;
  anchor_utc: string;
  fetched_at_utc: string;
  model_version: string;
  pilot: {
    name: string;
    /** [min_lon, min_lat, max_lon, max_lat] */
    bbox: [number, number, number, number];
    max_route_m: number;
  };
  modes: ModeInfo[];
  landmarks: Landmark[];
  demo_trip: { start_id: string; end_id: string; mode: Mode } | null;
  replays: ReplayInfo[];
  /** [first, last] hour of the air forecast, UTC. Live trips must fit inside it. */
  coverage_utc: [string, string] | null;
  /** Present for a recorded replay: the morning it covers. */
  replay: { replay_id: string; date_local: string } | null;
  stations: Station[];
  validation: ValidationReport | null;
  forecast_scorecard?: ForecastScorecard | null;
  air_map?: AirMap | null;
  sources: Source[];
  warnings: string[];
}

export interface AirMap {
  anchor_utc: string;
  cells: { bounds: [number, number, number, number]; pm25_ug_m3: number | null; quality: Quality }[];
  hours: { time_utc: string; factor: number | null }[];
}

// ---------------------------------------------------------------------------
// Errors: {"error":{"code":"...","message":"..."},"request_id":"..."}
// ---------------------------------------------------------------------------

export interface ApiErrorBody {
  error: { code: string; message: string };
  request_id?: string;
}

/** GET /v1/briefing: the spoken morning air report (fixed templates, numbers from the snapshot). */
export interface BriefingResponse {
  language: "en" | "hi";
  text: string;
  /** MP3 read by Amazon Polly, base64; null when audio isn't available (the text still is). */
  audio_mp3_base64: string | null;
  voice: string | null;
  data_mode: DataMode;
  anchor_utc: string;
}
