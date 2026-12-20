/**
 * The only place the app talks to the backend.
 *
 * If VITE_API_BASE_URL is set, requests go to M3's HTTP API. If it is empty,
 * the client answers from bundled synthetic fixtures, so the UI can be built
 * and demoed before the backend exists. Components never know which one
 * answered: they read `data_mode` from the payload, like they will in prod.
 */
import type { ApiErrorBody, BriefingResponse, CompareRequest, CompareResponse, ContextResponse, IndoorPlace, LonLat, Place } from "./types";
import syntheticContext from "../fixtures/synthetic-context.json";
import { haversineM } from "../lib/geo";
import { isBundledDemo } from "../lib/tripLink";
import { DEFAULT_DEMO_TRIP, DEFAULT_MODES, LANDMARKS, MAX_ROUTE_M, PILOT_NAME, SOURCE_INFO } from "../config/pilot";

const BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/+$/, "");
const TIMEOUT_MS = 20_000;

export const usingFixtures = BASE_URL === "" || (typeof window !== "undefined" && isBundledDemo(window.location.search));

/** Every failure the UI has to explain, mapped from HTTP status or transport. */
export type ApiErrorKind =
  | "bad_request" // 400
  | "unsupported" // 422: area, mode or data coverage not supported
  | "no_routes" // 422 no_routes: no walkable route between the points
  | "demo_only" // 422 fixture: synthetic demo data only covers its saved trip
  | "rate_limited" // 429 rate_limited: too many requests, retry shortly
  | "quota" // 429 quota: the route provider refused; do not auto-retry
  | "upstream" // 502: a provider failed
  | "no_snapshot" // 503: no usable air-quality snapshot
  | "network"
  | "timeout"
  | "malformed" // response did not match the contract
  | "unknown";

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly requestId: string | null;
  /** Seconds to wait before retrying, when the server says (Retry-After). */
  readonly retryAfterS: number | null;

  constructor(kind: ApiErrorKind, message: string, requestId: string | null = null, retryAfterS: number | null = null) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.requestId = requestId;
    this.retryAfterS = retryAfterS;
  }
}

/** M3's error.code refines the HTTP status where the UI must act differently. */
const CODE_KIND: Record<string, ApiErrorKind> = {
  no_routes: "no_routes",
  fixture: "demo_only",
  rate_limited: "rate_limited",
  quota: "quota",
};

const STATUS_KIND: Record<number, ApiErrorKind> = {
  400: "bad_request",
  422: "unsupported",
  429: "rate_limited",
  502: "upstream",
  503: "no_snapshot",
  504: "timeout",
};

/** Used only when the server gives no message of its own. */
const FALLBACK_MESSAGE: Record<number, string> = {
  404: "The BreathRoute API was not found at the configured address.",
  500: "The BreathRoute server had an internal error.",
};

/** fetch + timeout + typed errors. `signal` lets the caller cancel stale requests. */
async function request<T>(path: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      ...init,
      headers: { Accept: "application/json", ...init.headers },
      signal: combined,
    });
  } catch (err) {
    if (signal?.aborted) throw err; // caller cancelled: not an error to show
    if (timeout.aborted) throw new ApiError("timeout", "The server took too long to respond.");
    throw new ApiError("network", "Could not reach the BreathRoute server.");
  }

  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const parsed = body as Partial<ApiErrorBody> | null;
    const code = parsed?.error?.code ?? "";
    const retryAfter = Number(response.headers.get("Retry-After"));
    throw new ApiError(
      CODE_KIND[code] ?? STATUS_KIND[response.status] ?? "unknown",
      parsed?.error?.message ?? FALLBACK_MESSAGE[response.status] ?? `The server returned an error (${response.status}).`,
      parsed?.request_id ?? response.headers.get("X-Request-ID"),
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    );
  }
  if (body === null) throw new ApiError("malformed", "The server sent a response we could not read.");
  return body as T;
}

const DATA_MODES = ["live", "recorded", "synthetic"];

/**
 * Turns either context shape into the one the UI uses:
 * - M3's API: `pilot_bounds`, `sources` as strings, no modes, landmarks or
 *   demo trip. The frontend fills those from config/pilot.ts.
 * - Our fixtures: the fuller proposed shape (handoff/FOR-M3-backend.md).
 * Fields the API does send always win over frontend defaults.
 * Throws "malformed" if the essentials are missing, so a wrong endpoint or
 * contract drift shows up as a clear error, not a broken map.
 */
export function normalizeContext(x: unknown): ContextResponse {
  const c = (x ?? {}) as Record<string, unknown> & Partial<ContextResponse>;
  const bbox = (c.pilot as ContextResponse["pilot"] | undefined)?.bbox ?? (c.pilot_bounds as unknown);
  const ok =
    typeof c.snapshot_id === "string" &&
    DATA_MODES.includes(c.data_mode as string) &&
    typeof c.anchor_utc === "string" &&
    Array.isArray(bbox) &&
    bbox.length === 4 &&
    bbox.every((v) => typeof v === "number") &&
    Array.isArray(c.stations);
  if (!ok) throw new ApiError("malformed", "The context response did not match the expected format.");

  const rawSources: unknown[] = Array.isArray(c.sources) ? c.sources : [];
  const sources = rawSources.map((src) => {
    if (typeof src === "string") return { name: src, url: SOURCE_INFO[src]?.url ?? null, role: SOURCE_INFO[src]?.role ?? "" };
    const o = src as { name: string; url?: string | null; role?: string };
    return { name: o.name, url: o.url ?? SOURCE_INFO[o.name]?.url ?? null, role: o.role ?? SOURCE_INFO[o.name]?.role ?? "" };
  });

  return {
    request_id: String(c.request_id ?? ""),
    snapshot_id: c.snapshot_id as string,
    data_mode: c.data_mode as ContextResponse["data_mode"],
    anchor_utc: c.anchor_utc as string,
    fetched_at_utc: String(c.fetched_at_utc ?? c.anchor_utc),
    model_version: String(c.model_version ?? "unknown"),
    pilot: {
      name: c.pilot?.name ?? PILOT_NAME,
      bbox: bbox as ContextResponse["pilot"]["bbox"],
      max_route_m: c.pilot?.max_route_m ?? MAX_ROUTE_M,
    },
    modes: Array.isArray(c.modes) && c.modes.length > 0 ? c.modes : DEFAULT_MODES,
    landmarks: Array.isArray(c.landmarks) && c.landmarks.length > 0 ? c.landmarks : LANDMARKS,
    demo_trip: c.demo_trip !== undefined ? c.demo_trip : DEFAULT_DEMO_TRIP,
    replays: Array.isArray(c.replays) ? c.replays : [],
    coverage_utc:
      Array.isArray(c.coverage_utc) && c.coverage_utc.length === 2 && c.coverage_utc.every((t: unknown) => typeof t === "string")
        ? (c.coverage_utc as [string, string])
        : null,
    replay:
      c.replay && typeof c.replay.replay_id === "string" && typeof c.replay.date_local === "string"
        ? { replay_id: c.replay.replay_id, date_local: c.replay.date_local }
        : null,
    stations: c.stations as ContextResponse["stations"],
    validation: c.validation ?? null,
    forecast_scorecard: c.forecast_scorecard ?? null,
    air_map: c.air_map ?? null,
    sources,
    warnings: Array.isArray(c.warnings) ? c.warnings : [],
  };
}

export function assertCompare(x: unknown): asserts x is CompareResponse {
  const c = x as Partial<CompareResponse> | null;
  const ok =
    !!c &&
    typeof c.snapshot_id === "string" &&
    (c.data_mode === "live" || c.data_mode === "recorded" || c.data_mode === "synthetic") &&
    Array.isArray(c.routes) &&
    Array.isArray(c.options) &&
    c.options.every((o) => typeof o?.departure_utc === "string" && Array.isArray(o.scores)) &&
    c.routes.every((r) => r?.geometry?.type === "LineString" && Array.isArray(r.geometry.coordinates));
  if (!ok) throw new ApiError("malformed", "The route comparison did not match the expected format.");
}

export async function getContext(
  query: { data_mode: "live" | "recorded" | "synthetic"; replay_id?: string },
  signal?: AbortSignal,
): Promise<ContextResponse> {
  if (usingFixtures) return normalizeContext(structuredClone(syntheticContext));
  const params = new URLSearchParams({ data_mode: query.data_mode });
  if (query.replay_id) params.set("replay_id", query.replay_id);
  return normalizeContext(await request<unknown>(`/v1/context?${params}`, { method: "GET" }, signal));
}

export async function compare(req: CompareRequest, signal?: AbortSignal): Promise<CompareResponse> {
  if (usingFixtures) return compareFromFixture(req, signal);
  const data = await request<unknown>(
    "/v1/compare",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) },
    signal,
  );
  assertCompare(data);
  return data;
}

/**
 * The morning air report in English or Hindi, from GET /v1/briefing. Fixture
 * mode has no backend, so the app doesn't offer the report there.
 */
export async function getBriefing(
  query: { lang: "en" | "hi"; data_mode: "live" | "recorded" | "synthetic"; replay_id?: string },
  signal?: AbortSignal,
): Promise<BriefingResponse> {
  const params = new URLSearchParams({ lang: query.lang, data_mode: query.data_mode });
  if (query.replay_id) params.set("replay_id", query.replay_id);
  const data = await request<Partial<BriefingResponse>>(`/v1/briefing?${params}`, { method: "GET" }, signal);
  if (typeof data.text !== "string" || !data.text) throw new ApiError("malformed", "The air report did not match the expected format.");
  return { ...data, audio_mp3_base64: typeof data.audio_mp3_base64 === "string" ? data.audio_mp3_base64 : null } as BriefingResponse;
}

/** Searches already made this visit. Typing back over a word costs no request. */
const placeCache = new Map<string, Place[]>();
const PLACE_CACHE_SIZE = 50;

/**
 * Places matching what someone typed, from Amazon Location Service via
 * GET /v1/places. The API limits results to the pilot area. Without a backend
 * (fixture mode) there is nothing to search: the box still offers the preset places.
 */
export async function searchPlaces(text: string, signal?: AbortSignal): Promise<Place[]> {
  const q = text.trim();
  const key = q.toLowerCase();
  const cached = placeCache.get(key);
  if (cached) return cached;
  let places: Place[];
  if (usingFixtures) {
    places = [];
  } else {
    const data = await request<{ places?: unknown }>(`/v1/places?${new URLSearchParams({ q })}`, { method: "GET" }, signal);
    if (!Array.isArray(data.places)) throw new ApiError("malformed", "The place search did not match the expected format.");
    places = (data.places as Place[]).filter(
      (p) => typeof p?.name === "string" && typeof p.address === "string" && Array.isArray(p.coord) && p.coord.length === 2,
    );
  }
  if (placeCache.size >= PLACE_CACHE_SIZE) placeCache.delete(placeCache.keys().next().value!);
  placeCache.set(key, places);
  return places;
}

/** Pin addresses already looked up, keyed by the point rounded to ~11 m (as the API rounds it). */
const reverseCache = new Map<string, Place | null>();

/**
 * The nearest address to a dropped pin, from Amazon Location Service via
 * GET /v1/places/reverse, or null. Fixture mode has no backend: always null,
 * so the field keeps "Dropped pin".
 */
export async function reversePlace([lon, lat]: LonLat, signal?: AbortSignal): Promise<Place | null> {
  if (usingFixtures) return null;
  const key = `${lon.toFixed(4)},${lat.toFixed(4)}`;
  if (reverseCache.has(key)) return reverseCache.get(key) ?? null;
  const params = new URLSearchParams({ lon: lon.toFixed(4), lat: lat.toFixed(4) });
  const data = await request<{ place?: Place | null }>(`/v1/places/reverse?${params}`, { method: "GET" }, signal);
  const place = data.place && typeof data.place.name === "string" && Array.isArray(data.place.coord) ? data.place : null;
  if (reverseCache.size >= PLACE_CACHE_SIZE) reverseCache.delete(reverseCache.keys().next().value!);
  reverseCache.set(key, place);
  return place;
}

const nearbyCache = new Map<string, IndoorPlace[]>();

/**
 * Indoor places to exercise within 3 km of a point (gyms, indoor sports,
 * badminton, squash), from Amazon Location Service via GET /v1/places/nearby.
 * The point is rounded to about 110 m before it leaves the browser. Fixture
 * mode has no backend: always empty.
 */
export async function nearbyPlaces([lon, lat]: LonLat, signal?: AbortSignal): Promise<IndoorPlace[]> {
  if (usingFixtures) return [];
  const params = new URLSearchParams({ lon: lon.toFixed(3), lat: lat.toFixed(3) });
  const key = params.toString();
  const cached = nearbyCache.get(key);
  if (cached) return cached;
  const data = await request<{ places?: unknown }>(`/v1/places/nearby?${params}`, { method: "GET" }, signal);
  const raw = (Array.isArray(data.places) ? data.places : []) as (Partial<IndoorPlace> | null)[];
  const places = raw.filter(
    (p): p is IndoorPlace =>
      !!p &&
      typeof p.id === "string" &&
      typeof p.name === "string" &&
      typeof p.address === "string" &&
      typeof p.kind === "string" &&
      Array.isArray(p.coord) &&
      p.coord.length === 2 &&
      p.coord.every((n: unknown) => typeof n === "number" && Number.isFinite(n)),
  );
  if (nearbyCache.size >= PLACE_CACHE_SIZE) nearbyCache.delete(nearbyCache.keys().next().value!);
  nearbyCache.set(key, places);
  return places;
}

// ---------------------------------------------------------------------------
// Fixture mode
// ---------------------------------------------------------------------------

/** How close a picked point must be to the fixture's endpoints to reuse its routes. */
const FIXTURE_MATCH_M = 250;
/** A short pause so loading states are visible and testable, like a real request. */
const FIXTURE_LATENCY_MS = 650;

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });
}

/**
 * Edge-case payloads for testing every state the UI must explain. Choose one
 * with ?fixture=<name>. They apply to the demo trip in run mode.
 */
const VARIANTS: Record<string, FixtureLoader> = {
  different: () => import("../fixtures/variant-different.json"),
  "single-route": () => import("../fixtures/variant-single-route.json"),
  "missing-scores": () => import("../fixtures/variant-missing-scores.json"),
  "partial-coverage": () => import("../fixtures/variant-partial-coverage.json"),
};

/** Simulated failures, so error screens can be seen and tested. */
const SIMULATED_ERRORS: Record<string, ApiError> = {
  "error-503": new ApiError("no_snapshot", "No usable air-quality snapshot is available for this date.", "fixture-503"),
  "error-429": new ApiError("rate_limited", "The routing provider's quota was reached. Try again in a minute.", "fixture-429"),
  "error-network": new ApiError("network", "Could not reach the BreathRoute server."),
};

/** The ?fixture= value, if any. Only read in fixture mode. */
export function fixtureVariant(): string | null {
  return new URLSearchParams(window.location.search).get("fixture");
}

type FixtureLoader = () => Promise<{ default: unknown }>;

/**
 * The trips the bundled demo data covers, by landmark. Routes and walking
 * times in these files come from the OSM foot router (scripts/make_fixtures.py).
 */
const FIXTURE_TRIPS: { start_id: string; end_id: string; walk: FixtureLoader; run: FixtureLoader }[] = [
  {
    start_id: "india-gate",
    end_id: "lodhi-garden",
    walk: () => import("../fixtures/synthetic-compare-walk.json"),
    run: () => import("../fixtures/synthetic-compare-run.json"),
  },
  {
    start_id: "khan-market",
    end_id: "safdarjung-tomb",
    walk: () => import("../fixtures/synthetic-compare-khan-safdarjung-walk.json"),
    run: () => import("../fixtures/synthetic-compare-khan-safdarjung-run.json"),
  },
];

/** The demo trip whose start and end are within FIXTURE_MATCH_M of these points, if any. */
function fixtureTripFor(start: LonLat, end: LonLat) {
  const near = (point: LonLat, id: string) => {
    const landmark = LANDMARKS.find((l) => l.id === id);
    return !!landmark && haversineM(point, landmark.coord) <= FIXTURE_MATCH_M;
  };
  return FIXTURE_TRIPS.find((t) => near(start, t.start_id) && near(end, t.end_id)) ?? null;
}

/**
 * Answers from the bundled synthetic payloads. They only cover the demo
 * trips, so other points get the same typed "unsupported" error the API would
 * send for an area it has no data for. Fixtures load on demand (code-split).
 */
async function compareFromFixture(req: CompareRequest, signal?: AbortSignal): Promise<CompareResponse> {
  await wait(FIXTURE_LATENCY_MS, signal);
  const variant = fixtureVariant();
  const simulated = variant ? SIMULATED_ERRORS[variant] : undefined;
  if (simulated) throw simulated;
  if (req.mode === "cycle") {
    throw new ApiError("unsupported", "Cycling routes are not available yet. Choose walk or run.");
  }
  if (req.trip_type === "loop") {
    if (req.mode !== "run") {
      throw new ApiError(
        "unsupported",
        "The demo loops cover run mode from India Gate. Walk and cycle loops need the live BreathRoute service.",
      );
    }
    const indiaGate = LANDMARKS.find((l) => l.id === "india-gate");
    const matchesStart = !!indiaGate && haversineM(req.start, indiaGate.coord) <= FIXTURE_MATCH_M;
    const loader =
      req.target_distance_m === 3000
        ? () => import("../fixtures/synthetic-compare-loop-3km-run.json")
        : req.target_distance_m === 5000
          ? () => import("../fixtures/synthetic-compare-loop-5km-run.json")
          : null;
    if (!matchesStart || !loader) {
      throw new ApiError(
        "unsupported",
        "The demo loops cover 3 km and 5 km runs starting at India Gate. Other places and distances need the live BreathRoute service.",
      );
    }
    const data = structuredClone((await loader()).default) as unknown as CompareResponse;
    if (typeof req.loop_seed === "number") data.loop_seed = req.loop_seed;
    assertCompare(data);
    return data;
  }
  if (!req.end) {
    throw new ApiError("bad_request", "Choose a destination to compare routes.");
  }
  const trip = fixtureTripFor(req.start, req.end);
  if (!trip) {
    throw new ApiError(
      "unsupported",
      "The demo covers two trips: India Gate to Lodhi Garden, and Khan Market to Safdarjung's Tomb. Other points need the live BreathRoute service.",
    );
  }
  // Edge-case variants exist for the main demo trip, in run mode.
  const loader = variant && VARIANTS[variant] && req.mode === "run" && trip === FIXTURE_TRIPS[0] ? VARIANTS[variant] : trip[req.mode];
  const data: unknown = structuredClone((await loader()).default);
  assertCompare(data);
  return data;
}
