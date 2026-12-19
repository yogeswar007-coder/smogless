/**
 * Display formatting. Every time shown to a user is IST (Asia/Kolkata) and
 * comes from a payload timestamp, never from the device clock.
 */

const IST = "Asia/Kolkata";

const timeFmt = new Intl.DateTimeFormat("en-IN", {
  timeZone: IST,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const dateFmt = new Intl.DateTimeFormat("en-IN", {
  timeZone: IST,
  day: "numeric",
  month: "short",
  year: "numeric",
});

const isoDateFmt = new Intl.DateTimeFormat("en-CA", { timeZone: IST, year: "numeric", month: "2-digit", day: "2-digit" });

/** "2026-12-18T20:00:00Z" → "2026-12-19" (the IST calendar date, as the API expects). */
export function isoDateIST(isoUtc: string): string {
  return isoDateFmt.format(new Date(isoUtc));
}

/** "2026-12-18T01:30:00Z" → "07:00" */
export function formatTimeIST(isoUtc: string): string {
  return timeFmt.format(new Date(isoUtc));
}

/** "2026-12-18T01:30:00Z" → "18 Dec 2026" */
export function formatDateIST(isoUtc: string): string {
  return dateFmt.format(new Date(isoUtc));
}

/** Concentration: whole numbers; this data is not precise enough for decimals. */
export function formatPm25(value: number | null): string {
  return value === null ? "Not available" : `${Math.round(value)} µg/m³`;
}

export function formatDistance(metres: number | null): string {
  if (metres === null) return "Not available";
  return metres < 1000 ? `${Math.round(metres / 10) * 10} m` : `${(metres / 1000).toFixed(1)} km`;
}

/**
 * Minutes between two payload timestamps, used for "measured N min before
 * departure". Both values come from the data, not from the clock.
 */
export function minutesBetween(fromIsoUtc: string, toIsoUtc: string): number {
  return Math.round((Date.parse(toIsoUtc) - Date.parse(fromIsoUtc)) / 60_000);
}
