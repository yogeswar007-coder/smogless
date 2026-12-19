import type { ValidationReport } from "../api/types";
import { formatDateIST } from "./format";
/**
 * India's National AQI bands for PM2.5 (CPCB). People in Delhi read air
 * quality in these words and colours every day, so a PM2.5 number is shown
 * with its band ("Very poor") instead of on its own.
 *
 * The official bands are defined on 24-hour averages; here they label hourly
 * or route-average estimates, so the band is a guide, and the UI says so.
 * The number always comes from the data; this only names its range.
 */

export type BandKey = "good" | "satisfactory" | "moderate" | "poor" | "very_poor" | "severe";

export interface Band {
  key: BandKey;
  label: string;
  /** Close to the CPCB colour scale (yellow darkened so it shows on a light page); swatches only, never text. */
  color: string;
}

/** Upper bound of each band in µg/m³, after rounding to a whole number. */
const BANDS: { max: number; band: Band }[] = [
  { max: 30, band: { key: "good", label: "Good", color: "#00b050" } },
  { max: 60, band: { key: "satisfactory", label: "Satisfactory", color: "#92d050" } },
  { max: 90, band: { key: "moderate", label: "Moderate", color: "#e6d200" } },
  { max: 120, band: { key: "poor", label: "Poor", color: "#ff9900" } },
  { max: 250, band: { key: "very_poor", label: "Very poor", color: "#e31a1c" } },
  { max: Infinity, band: { key: "severe", label: "Severe", color: "#a50f15" } },
];

export function pm25Band(ugM3: number | null): Band | null {
  if (ugM3 === null || !Number.isFinite(ugM3) || ugM3 < 0) return null;
  const v = Math.round(ugM3);
  return BANDS.find((b) => v <= b.max)!.band;
}

/** "Very poor" or "Very poor to severe" for a range of readings. */
export function bandRange(values: number[]): string | null {
  const bands = values.map(pm25Band).filter((b): b is Band => b !== null);
  if (bands.length === 0) return null;
  const order = BANDS.map((b) => b.band.key);
  const sorted = [...bands].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  const low = sorted[0]!;
  const high = sorted[sorted.length - 1]!;
  return low.key === high.key ? low.label : `${low.label} to ${high.label.toLowerCase()}`;
}

/**
 * M1's station hold-out error as a share of a typical reading ("within about
 * 23%"), which means something to anyone; "MAE 34.4 µg/m³" does not.
 * Null when the report has no error or no usable rows.
 */
export function typicalErrorPct(report: ValidationReport): number | null {
  if (report.mae_ug_m3 == null || !Array.isArray(report.rows)) return null;
  const observed = report.rows.map((r) => r.observed).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (observed.length === 0) return null;
  const mean = observed.reduce((a, b) => a + b, 0) / observed.length;
  return mean > 0 ? (100 * report.mae_ug_m3) / mean : null;
}

/** "17 Dec 2026" or "16 Dec 2026 to 17 Dec 2026": the days the stations were tested on, in IST; null if unknown. */
export function testedOn(report: ValidationReport): string | null {
  const range = report.time_range_utc;
  if (!range || !range[0] || !range[1]) return null;
  const [a, b] = [formatDateIST(range[0]), formatDateIST(range[1])];
  return a === b ? a : `${a} to ${b}`;
}
