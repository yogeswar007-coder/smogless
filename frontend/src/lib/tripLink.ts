/**
 * The trip in the address bar, so a comparison can be shared or reopened:
 *   ?start=india-gate&end=lodhi-garden&mode=run&at=07:30
 *   ?start=77.21,28.61&end=77.23,28.62&mode=run
 *   ?start=…&end=…&mode=walk&school=08:00   (a school walk, planned around the start of school)
 * Places that are landmarks use their id (readable); others use lon,lat.
 * Other parameters (fixture, scenario, data) are kept untouched.
 */
import type { DataMode, Landmark, LonLat, Mode } from "../api/types";
import { haversineM } from "./geo";

export type PlaceRef = { landmarkId: string } | { coord: LonLat };

export interface TripLink {
  start: PlaceRef | null;
  end: PlaceRef | null;
  /** Target round-trip distance in metres (1000–10000), when ?loop= is set. */
  loop: number | null;
  /** True when ?mystery=1 is set on a loop link. */
  mystery: boolean;
  /** Optional base seed (0–1000000) so a shared Mystery Run reproduces the same loops. */
  seed: number | null;
  mode: Mode | null;
  /** Departure time in IST, "HH:MM". */
  at: string | null;
  /** School walk: when school starts, IST "HH:MM". Null for an ordinary trip. */
  school: string | null;
  data: DataMode | null;
  /** M3's synthetic test scenario, passed through to /v1/compare. */
  scenario: string | null;
  /** Which recorded replay to open (?data=recorded&replay=<id>). */
  replay: string | null;
}

const MODES: Mode[] = ["walk", "run", "cycle"];
const DATA_MODES: DataMode[] = ["live", "recorded", "synthetic"];

/** An explicit, shareable synthetic demo that never needs the scoring API. */
export const BUNDLED_DEMO_LINK = "?data=synthetic&bundled=1&start=india-gate&end=lodhi-garden&mode=run";

export function isBundledDemo(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get("data") === "synthetic" && params.get("bundled") === "1";
}

function parsePlace(value: string | null): PlaceRef | null {
  if (!value) return null;
  const parts = value.split(",");
  if (parts.length === 2) {
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90) return { coord: [lon, lat] };
    return null;
  }
  return /^[a-z0-9-]+$/.test(value) ? { landmarkId: value } : null;
}

export function parseTripLink(search: string): TripLink {
  const q = new URLSearchParams(search);
  const mode = q.get("mode");
  const data = q.get("data");
  const at = q.get("at");
  const rawLoop = q.get("loop");
  const loopNum = rawLoop && /^\d+$/.test(rawLoop) ? Number(rawLoop) : NaN;
  const loop = Number.isFinite(loopNum) && loopNum >= 1000 && loopNum <= 10000 ? loopNum : null;
  const rawSeed = q.get("seed");
  const seedNum = rawSeed && /^\d+$/.test(rawSeed) ? Number(rawSeed) : NaN;
  const seed = loop !== null && Number.isFinite(seedNum) && seedNum >= 0 && seedNum <= 1_000_000 ? seedNum : null;
  const mystery = loop !== null && q.get("mystery") === "1";
  const school = loop === null ? q.get("school") : null;
  return {
    start: parsePlace(q.get("start")),
    end: parsePlace(q.get("end")),
    loop,
    mystery,
    seed,
    mode: MODES.includes(mode as Mode) ? (mode as Mode) : null,
    at: at && /^\d{2}:\d{2}$/.test(at) ? at : null,
    school: school && /^\d{2}:\d{2}$/.test(school) ? school : null,
    replay: q.get("replay") || null,
    data: DATA_MODES.includes(data as DataMode) ? (data as DataMode) : null,
    scenario: q.get("scenario"),
  };
}

/** Find the landmark or use the coordinates; null if a landmark id is unknown. */
export function resolvePlace(ref: PlaceRef, landmarks: Landmark[]): { coord: LonLat; landmarkId: string | null } | null {
  if ("coord" in ref) return { coord: ref.coord, landmarkId: null };
  const landmark = landmarks.find((l) => l.id === ref.landmarkId);
  return landmark ? { coord: landmark.coord, landmarkId: landmark.id } : null;
}

function formatPlace(place: { coord: LonLat; landmarkId: string | null }): string {
  return place.landmarkId ?? `${place.coord[0].toFixed(5)},${place.coord[1].toFixed(5)}`;
}

/** The new query string for the current trip; keeps any other parameters. */
export function tripLinkSearch(
  current: string,
  trip: {
    start: { coord: LonLat; landmarkId: string | null } | null;
    end: { coord: LonLat; landmarkId: string | null } | null;
    tripType?: "point_to_point" | "loop" | "mystery";
    targetDistanceM?: number;
    loopSeed?: number | null;
    mode: Mode;
    at: string | null;
    school?: string | null;
  },
): string {
  const q = new URLSearchParams(current);
  const set = (key: string, value: string | null) => (value === null ? q.delete(key) : q.set(key, value));
  const isLoop = trip.tripType === "loop" || trip.tripType === "mystery";
  const isMystery = trip.tripType === "mystery";
  set("start", trip.start ? formatPlace(trip.start) : null);
  set("end", isLoop ? null : trip.end ? formatPlace(trip.end) : null);
  set("loop", isLoop && trip.targetDistanceM ? String(Math.round(trip.targetDistanceM)) : null);
  set("mystery", isMystery ? "1" : null);
  set("seed", isMystery && typeof trip.loopSeed === "number" ? String(trip.loopSeed) : null);
  set("mode", trip.start || (!isLoop && trip.end) ? trip.mode : null);
  set("at", trip.at);
  set("school", !isLoop && (trip.start || trip.end) ? (trip.school ?? null) : null);
  const text = q.toString().replace(/%2C/g, ",").replace(/%3A/g, ":");
  return text ? `?${text}` : "";
}

// ---------------------------------------------------------------------------
// Hand-off to Google Maps for turn-by-turn directions
// ---------------------------------------------------------------------------

/** Google's directions links allow at most 3 stops in between on mobile. */
const HANDOFF_STOPS = [0.25, 0.5, 0.75];

/** The point a given share of the way along a line, by distance. */
function pointAlong(coords: LonLat[], share: number): LonLat {
  const legs = coords.slice(1).map((c, i) => haversineM(coords[i]!, c));
  const total = legs.reduce((a, b) => a + b, 0);
  let target = total * share;
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i]!;
    if (target <= leg && leg > 0) {
      const t = target / leg; // how far along this leg, 0..1
      const [a, b] = [coords[i]!, coords[i + 1]!];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    target -= leg;
  }
  return coords[coords.length - 1]!;
}

const latLon = ([lon, lat]: LonLat) => `${lat.toFixed(5)},${lon.toFixed(5)}`;

/**
 * A Google Maps directions link that follows our route through three points
 * along it. Google may still adjust the path between them, so the button
 * using this says "Directions in Google Maps", not "exact route".
 * Running uses walking directions (Google has no running mode).
 */
export function googleMapsDirectionsUrl(coords: LonLat[], mode: Mode): string | null {
  if (coords.length < 2) return null;
  const q = new URLSearchParams({
    api: "1",
    origin: latLon(coords[0]!),
    destination: latLon(coords[coords.length - 1]!),
    travelmode: mode === "cycle" ? "bicycling" : "walking",
  });
  if (coords.length > 2) q.set("waypoints", HANDOFF_STOPS.map((s) => latLon(pointAlong(coords, s))).join("|"));
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}
