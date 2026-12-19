/**
 * The modelling behind a route's estimate, in plain terms: how the dose
 * adds up, how close the air stations are, and how much to trust it.
 * Every number comes from the compare response; nothing is invented here.
 */
import type { CompareResponse, Route, RouteScore } from "../api/types";

/** Dose for one route at every departure time; null where there is no estimate. */
export function doseSeries(data: CompareResponse, routeId: string): (number | null)[] {
  return data.options.map((o) => o.scores.find((s) => s.route_id === routeId)?.dose_ug ?? null);
}

/** Micrograms: one decimal below 10 (small doses), whole numbers above. */
export function formatDose(ug: number): string {
  return ug < 10 ? `${(Math.round(ug * 10) / 10).toFixed(1)} µg` : `${Math.round(ug)} µg`;
}

export interface DoseFormula {
  meanPm25: number;
  minutes: number;
  litresPerMinute: number;
  dose: number;
}

/**
 * The README formula, dose = average PM2.5 × minutes × breathing rate, with
 * this route's inputs. Null when an input is missing, or when the inputs
 * don't reproduce the backend's dose within 3% (then showing them would mislead).
 */
export function doseFormula(score: RouteScore | null, route: Route | undefined, litresPerMinute: number): DoseFormula | null {
  if (!score || !route || score.dose_ug === null || score.mean_pm25_ug_m3 === null) return null;
  if (!(litresPerMinute > 0) || !(route.duration_s > 0) || !(score.dose_ug > 0)) return null;
  const minutes = route.duration_s / 60;
  const product = (score.mean_pm25_ug_m3 * minutes * litresPerMinute) / 1000; // litres → m³
  if (Math.abs(product - score.dose_ug) / score.dose_ug > 0.03) return null;
  return { meanPm25: score.mean_pm25_ug_m3, minutes, litresPerMinute, dose: score.dose_ug };
}

export interface QualityNote {
  label: "Good" | "Rough" | "No estimate";
  text: string;
}

/** The model's notes, mapped to what they mean for this route. Matched by phrase, so wording tweaks upstream still work. */
const REASONS: [string, string][] = [
  ["outside the surrounding station pattern", "Part of the route is outside the ring of air stations, so its air is estimated from stations on one side."],
  ["Fewer than three nearby", "Some stretches have fewer than 3 air stations nearby."],
  ["more than 3 km away", "Some stretches are more than 3 km from an air station."],
  ["Unmatched stations were excluded", "Some stations were missing an hour of readings."],
  ["outside station coverage", "Part of the route is outside the area our air stations cover."],
];

/** How much to trust this route's estimate, and why, in one or two sentences. */
export function qualityNote(score: RouteScore | null): QualityNote {
  if (!score || score.quality === "unavailable" || score.dose_ug === null) {
    return { label: "No estimate", text: "There aren't enough air stations near this route to estimate it." };
  }
  if (score.quality === "adequate") {
    return { label: "Good", text: "At least 3 air stations around every stretch, the nearest within 3 km." };
  }
  const reasons = REASONS.filter(([phrase]) => score.notes.some((n) => n.includes(phrase))).map(([, text]) => text);
  return { label: "Rough", text: reasons.length > 0 ? reasons.join(" ") : "There are few air stations near this route." };
}

/**
 * Round axis ticks that cover [min, max] in 2 or 3 steps of 1, 2 or 5 × 10ⁿ.
 * A flat series gets some room either side so the line sits mid-chart.
 */
export function niceTicks(min: number, max: number): number[] {
  let lo = min;
  let hi = max;
  if (hi - lo < 1e-9) {
    const pad = Math.max(Math.abs(hi) * 0.1, 1);
    lo -= pad;
    hi += pad;
  }
  const rough = (hi - lo) / 2;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 5, 10].find((m) => m * power >= rough) ?? 10) * power;
  const first = Math.floor(lo / step) * step;
  const ticks: number[] = [];
  let t = first;
  do {
    ticks.push(Math.round(t * 1e6) / 1e6);
    t += step;
  } while (ticks[ticks.length - 1]! < hi - 1e-9);
  return ticks;
}

// ---------------------------------------------------------------------------
// Plain-language comparisons for "What this means for you"
// ---------------------------------------------------------------------------

/**
 * Air an adult breathes sitting still, L/min. Typical resting values are
 * 6–8; the higher end keeps the comparison below from overstating.
 */
export const RESTING_L_MIN = 8;

/** WHO 2021 air quality guideline for PM2.5, 24-hour mean, µg/m³. */
export const WHO_DAILY_PM25 = 15;

/** Minutes sitting outside in the same air that would take in the same PM2.5. */
export function sittingMinutes(tripMinutes: number, litresPerMinute: number): number {
  return (tripMinutes * litresPerMinute) / RESTING_L_MIN;
}

const QUARTERS = ["", "¼", "½", "¾"];

/** "40 min", "about 1 hour", "2½ hours": rounded to what a person would say. */
export function formatSitting(minutes: number): string {
  if (minutes < 55) return `${Math.max(5, Math.round(minutes / 5) * 5)} min`;
  const quarters = Math.round(minutes / 15);
  const whole = Math.floor(quarters / 4);
  const part = QUARTERS[quarters % 4];
  if (whole === 1 && !part) return "1 hour";
  return `${whole === 0 ? "" : whole}${part} hours`;
}

/** How many times the WHO daily guideline this average is, or null when within it. */
export function whoMultiple(meanPm25: number): number | null {
  if (meanPm25 <= WHO_DAILY_PM25) return null;
  const x = meanPm25 / WHO_DAILY_PM25;
  // Whole numbers read naturally ("about 10×"); keep one decimal only for small multiples.
  return x < 3 ? Math.round(x * 10) / 10 : Math.round(x);
}
