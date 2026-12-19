/** Small geometry helpers. Coordinates are GeoJSON [lon, lat]; distances in metres. */
import type { LonLat } from "../api/types";

export type BBox = [number, number, number, number];

const EARTH_RADIUS_M = 6_371_000;

/** Great-circle distance in metres. */
export function haversineM([lon1, lat1]: LonLat, [lon2, lat2]: LonLat): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function insideBBox([lon, lat]: LonLat, [w, s, e, n]: BBox): boolean {
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

/** Bounding box of a set of coordinates, for fitting the map to routes. */
export function boundsOf(coords: LonLat[]): BBox {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon, lat] of coords) {
    w = Math.min(w, lon);
    s = Math.min(s, lat);
    e = Math.max(e, lon);
    n = Math.max(n, lat);
  }
  return [w, s, e, n];
}

/** Trips shorter than this are not worth comparing. */
export const MIN_TRIP_M = 200;

/**
 * Checks a proposed endpoint against the pilot rules. Returns a message that
 * says what to do instead, or null when the point is acceptable.
 */
export function endpointProblem(
  point: LonLat,
  other: LonLat | null,
  bbox: BBox,
  maxRouteM: number,
): string | null {
  if (!insideBBox(point, bbox)) {
    return "That point is outside the area we cover. Pick a point inside the dashed box.";
  }
  if (!other) return null;
  const apart = haversineM(point, other);
  if (apart < MIN_TRIP_M) {
    return "Start and destination are too close together. Pick points at least 200 m apart.";
  }
  if (apart > maxRouteM) {
    return `These points are ${(apart / 1000).toFixed(1)} km apart in a straight line. The pilot compares trips up to ${(maxRouteM / 1000).toFixed(0)} km.`;
  }
  return null;
}
