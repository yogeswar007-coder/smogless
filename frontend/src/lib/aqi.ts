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

/** Up to two decimals, as M1 reports them: 34.37, 45.86, 12.5. */
const plain = (n: number) => String(Number(n.toFixed(2)));

/**
 * M1's station hold-out test in plain words, with its real units and sample
 * count. We deliberately don't turn the error into a percentage: MAE divided
 * by the mean reading is a normalized statistic, and it does not mean single
 * estimates are "usually within" that share (M1, idw-v2 handoff).
 */
export function validationSentence(report: ValidationReport): string | null {
  if (report.mae_ug_m3 == null || !(report.sample_count > 0)) return null;
  const rmse = report.rmse_ug_m3 != null ? ` (RMSE ${plain(report.rmse_ug_m3)} µg/m³)` : "";
  const when = testedOn(report);
  return (
    `Across ${report.sample_count} station-hours${when ? ` from ${when}` : ""}, the estimate was off by ` +
    `${plain(report.mae_ug_m3)} µg/m³ on average${rmse}.`
  );
}

/** "17 Dec 2026" or "16 Dec 2026 to 17 Dec 2026": the days the stations were tested on, in IST; null if unknown. */
export function testedOn(report: ValidationReport): string | null {
  const range = report.time_range_utc;
  if (!range || !range[0] || !range[1]) return null;
  const [a, b] = [formatDateIST(range[0]), formatDateIST(range[1])];
  return a === b ? a : `${a} to ${b}`;
}
