/**
 * The path from the start to an indoor place, from the same /v1/compare the
 * main trip uses (same date, start times and travel mode), so its numbers
 * line up with the time strip. Shows the less smoggy of the paths found.
 */
import type { CompareResponse, LonLat } from "../api/types";

export interface IndoorTripSummary {
  routeId: string;
  coords: LonLat[];
  distanceM: number;
  durationS: number;
  /** PM2.5 breathed in on the way, µg; null when the air there isn't estimated. */
  doseUg: number | null;
  /** Average PM2.5 along the path, µg/m³; null when not estimated. */
  meanPm25: number | null;
}

export function indoorTripSummary(data: CompareResponse, slot: number): IndoorTripSummary | null {
  const option = data.options[Math.min(Math.max(slot, 0), data.options.length - 1)];
  const routeId = option?.lowest_dose_route_id ?? option?.fastest_route_id ?? data.routes[0]?.route_id;
  const route = data.routes.find((r) => r.route_id === routeId);
  if (!route || route.geometry.coordinates.length < 2) return null;
  const score = option?.scores.find((s) => s.route_id === route.route_id) ?? null;
  return {
    routeId: route.route_id,
    coords: route.geometry.coordinates,
    distanceM: route.distance_m,
    durationS: route.duration_s,
    doseUg: score?.dose_ug ?? null,
    meanPm25: score?.mean_pm25_ug_m3 ?? null,
  };
}
