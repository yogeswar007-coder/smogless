/**
 * Where the sun is, for tinting departure times by daylight.
 *
 * This is the standard NOAA solar-position approximation (good to about a
 * minute for sunrise). It uses only the date and the pilot zone's location,
 * so nothing here is measured or invented: it is astronomy.
 */

const RAD = Math.PI / 180;

/** Sun elevation above the horizon in degrees, for a UTC instant and a place. */
export function sunElevationDeg(utc: Date, lat: number, lon: number): number {
  const dayOfYear = Math.floor((Date.UTC(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate()) - Date.UTC(utc.getUTCFullYear(), 0, 0)) / 86_400_000);
  const hours = utc.getUTCHours() + utc.getUTCMinutes() / 60 + utc.getUTCSeconds() / 3600;
  const g = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (hours - 12) / 24); // fractional year, radians

  const eqTimeMin =
    229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl =
    0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);

  const solarMinutes = hours * 60 + eqTimeMin + 4 * lon;
  const hourAngle = (solarMinutes / 4 - 180) * RAD;
  const cosZenith = Math.sin(lat * RAD) * Math.sin(decl) + Math.cos(lat * RAD) * Math.cos(decl) * Math.cos(hourAngle);
  return 90 - Math.acos(Math.min(1, Math.max(-1, cosZenith))) / RAD;
}

export type Daylight = "night" | "twilight" | "day";

/** Night before civil dawn (sun below -6°), twilight until the sun is up, day after. */
export function daylightAt(utc: Date, lat: number, lon: number): Daylight {
  const e = sunElevationDeg(utc, lat, lon);
  if (e < -6) return "night";
  if (e < -0.833) return "twilight"; // -0.833° accounts for refraction and the sun's radius
  return "day";
}

/**
 * Sunrise as a UTC instant within [fromUtc, toUtc], found to the minute, or
 * null if the sun doesn't rise in that window.
 */
export function sunriseBetween(fromUtc: Date, toUtc: Date, lat: number, lon: number): Date | null {
  const up = (t: number) => sunElevationDeg(new Date(t), lat, lon) >= -0.833;
  let lo = fromUtc.getTime();
  let hi = toUtc.getTime();
  if (up(lo) || !up(hi)) return null;
  while (hi - lo > 30_000) {
    const mid = (lo + hi) / 2;
    if (up(mid)) hi = mid;
    else lo = mid;
  }
  return new Date(hi);
}
