/**
 * Pure helpers that turn a compare payload into what the UI shows.
 *
 * No number is invented here. Everything is read from the payload or derived
 * with the formulas in the shared README:
 *   detour    = lowest.duration_s - fastest.duration_s
 *   reduction = 100 * (fastest.dose - lowest.dose) / fastest.dose   (only when fastest.dose > 0)
 * When a value is missing we say so instead of guessing.
 */
import type { CompareResponse, DepartureOption, Route, RouteScore } from "../api/types";
import { formatTimeIST } from "./format";

/**
 * How a route is drawn and labelled for one departure slot.
 * "both" means the fastest route is also the lowest estimated dose.
 */
export type RouteRole = "fastest" | "lower" | "both" | "alternative";

export function routeRole(routeId: string, option: DepartureOption | undefined): RouteRole {
  if (!option) return "alternative";
  const isFastest = option.fastest_route_id === routeId;
  const isLowest = option.lowest_dose_route_id === routeId;
  if (isFastest && isLowest) return "both";
  if (isFastest) return "fastest";
  if (isLowest) {
    // Only call it "Less pollution" when that's measurably true: under SIMILAR_PCT is a tie,
    // and without a fastest-route estimate there's nothing to compare against.
    const fastest = option.fastest_route_id ? scoreFor(option, option.fastest_route_id) : null;
    const pct = reductionPct(fastest, scoreFor(option, routeId));
    return pct !== null && pct >= SIMILAR_PCT ? "lower" : "alternative";
  }
  return "alternative";
}

/**
 * Route names people already understand. "Less pollution" is comparative:
 * nothing here calls a route clean or safe.
 */
export const ROLE_LABEL: Record<RouteRole, string> = {
  fastest: "Fastest",
  lower: "Less pollution",
  both: "Fastest, least pollution",
  alternative: "Another route",
};

export const LOOP_ROLE_LABEL: Record<RouteRole, string> = {
  fastest: "Shortest",
  lower: "Less pollution",
  both: "Shortest, least pollution",
  alternative: "Another loop",
};

export function routeLabel(role: RouteRole, isLoop = false): string {
  return isLoop ? LOOP_ROLE_LABEL[role] : ROLE_LABEL[role];
}

export function formatTargetKm(targetM: number): string {
  const km = targetM / 1000;
  return Number.isInteger(km) ? `${km} km` : `${km.toFixed(1)} km`;
}

/** Pick a fresh base seed for Mystery Run, distinct from the previous one. */
export function pickNextLoopSeed(previous: number | null): number {
  const max = 999_999;
  for (let i = 0; i < 8; i++) {
    const candidate = 1 + Math.floor(Math.random() * max);
    if (candidate !== previous) return candidate;
  }
  return previous === 1 ? 2 : 1;
}

/**
 * Resolve the globally lowest-dose (departure slot, route) pair for a loop
 * comparison. Prefers the backend's `optimized_departure` when present.
 */
export function optimizedSlotIndex(data: CompareResponse): { slot: number; routeId: string } | null {
  const rec = data.optimized_departure?.recommended;
  if (rec) {
    const targetMs = Date.parse(rec.departure_utc);
    const slot = data.options.findIndex((o) => Date.parse(o.departure_utc) === targetMs);
    if (slot >= 0 && data.routes.some((r) => r.route_id === rec.route_id)) {
      return { slot, routeId: rec.route_id };
    }
  }
  let best: { slot: number; routeId: string; dose: number; durationS: number; ts: number } | null = null;
  data.options.forEach((option, slot) => {
    const ts = Date.parse(option.departure_utc);
    for (const route of data.routes) {
      const score = scoreFor(option, route.route_id);
      if (!hasDose(score)) continue;
      if (
        !best ||
        score.dose_ug < best.dose ||
        (score.dose_ug === best.dose &&
          (route.duration_s < best.durationS ||
            (route.duration_s === best.durationS &&
              (ts < best.ts || (ts === best.ts && route.route_id < best.routeId)))))
      ) {
        best = { slot, routeId: route.route_id, dose: score.dose_ug, durationS: route.duration_s, ts };
      }
    }
  });
  return best ? { slot: (best as { slot: number; routeId: string }).slot, routeId: (best as { slot: number; routeId: string }).routeId } : null;
}

/** Below this, two doses are reported as "similar" rather than as a winner. */
export const SIMILAR_PCT = 2;

// ---------------------------------------------------------------------------
// One departure slot, summarised
// ---------------------------------------------------------------------------

export interface RouteWithScore {
  route: Route;
  score: RouteScore | null;
}

export type SlotSummary =
  | { kind: "no_routes" }
  | { kind: "single_route"; only: RouteWithScore }
  | { kind: "no_scores"; fastest: RouteWithScore }
  | { kind: "same_route"; best: RouteWithScore; missingCount: number; total: number }
  | {
      kind: "different";
      fastest: RouteWithScore;
      lowest: RouteWithScore;
      detourS: number;
      /** null when the fastest route has no usable dose (no baseline). */
      reductionPct: number | null;
      missingCount: number;
      total: number;
    };

function scoreFor(option: DepartureOption, routeId: string): RouteScore | null {
  return option.scores.find((s) => s.route_id === routeId) ?? null;
}

function hasDose(score: RouteScore | null): score is RouteScore & { dose_ug: number } {
  return score !== null && score.dose_ug !== null && Number.isFinite(score.dose_ug);
}

/** Reads one slot of the payload into the one situation the UI must explain. */
export function summarizeSlot(data: CompareResponse, slot: number): SlotSummary {
  const option = data.options[slot];
  if (data.routes.length === 0 || !option) return { kind: "no_routes" };

  const withScore = (route: Route): RouteWithScore => ({ route, score: scoreFor(option, route.route_id) });

  if (data.routes.length === 1) return { kind: "single_route", only: withScore(data.routes[0]!) };

  const fastestRoute = data.routes.find((r) => r.route_id === option.fastest_route_id) ?? fastestByDuration(data.routes);
  const fastest = withScore(fastestRoute);
  const missingCount = data.routes.filter((r) => !hasDose(scoreFor(option, r.route_id))).length;
  const total = data.routes.length;

  const lowestRoute = data.routes.find((r) => r.route_id === option.lowest_dose_route_id);
  if (!lowestRoute || missingCount === total) return { kind: "no_scores", fastest };

  const lowest = withScore(lowestRoute);
  if (lowestRoute.route_id === fastestRoute.route_id) {
    return { kind: "same_route", best: lowest, missingCount, total };
  }
  return {
    kind: "different",
    fastest,
    lowest,
    detourS: lowestRoute.duration_s - fastestRoute.duration_s,
    reductionPct: reductionPct(fastest.score, lowest.score),
    missingCount,
    total,
  };
}

function fastestByDuration(routes: Route[]): Route {
  return [...routes].sort((a, b) => a.duration_s - b.duration_s || a.route_id.localeCompare(b.route_id))[0]!;
}

/** The README formula; null when there is no positive baseline to compare against. */
export function reductionPct(baseline: RouteScore | null, candidate: RouteScore | null): number | null {
  if (!hasDose(baseline) || !hasDose(candidate) || baseline.dose_ug <= 0) return null;
  return (100 * (baseline.dose_ug - candidate.dose_ug)) / baseline.dose_ug;
}

// ---------------------------------------------------------------------------
// Departure time: where the real differences usually are
// ---------------------------------------------------------------------------

export interface BestDeparture {
  slot: number;
  departureUtc: string;
  /** How much lower than the currently selected slot, in percent. */
  lowerByPct: number;
}

/**
 * For one route, the departure slot with the lowest estimated dose, if it is
 * meaningfully lower than the selected slot. Null when the selected slot is
 * already best, or when the doses needed are missing.
 */
export function bestDepartureFor(data: CompareResponse, routeId: string, selectedSlot: number): BestDeparture | null {
  const current = data.options[selectedSlot] ? scoreFor(data.options[selectedSlot]!, routeId) : null;
  if (!hasDose(current) || current.dose_ug <= 0) return null;

  let best: { slot: number; dose: number } | null = null;
  data.options.forEach((option, slot) => {
    const score = scoreFor(option, routeId);
    if (hasDose(score) && (best === null || score.dose_ug < best.dose)) best = { slot, dose: score.dose_ug };
  });
  if (best === null) return null;
  const { slot, dose } = best as { slot: number; dose: number };
  const lowerByPct = (100 * (current.dose_ug - dose)) / current.dose_ug;
  if (slot === selectedSlot || lowerByPct < SIMILAR_PCT) return null;
  return { slot, departureUtc: data.options[slot]!.departure_utc, lowerByPct };
}

/**
 * For the "when to leave" strip, on one route: how each departure time
 * compares with the time the person picked (negative = less pollution),
 * and which time is lowest. Comparing with *their* time keeps every number
 * on screen consistent: the 09:30 cell and "Leave at 09:30 for 9% less"
 * show the same 9%. Null where a dose is missing.
 */
export function timeComparison(
  data: CompareResponse,
  routeId: string,
  slot: number,
): { changes: (number | null)[]; bestSlot: number | null } {
  const doses = data.options.map((option) => {
    const score = scoreFor(option, routeId);
    return hasDose(score) ? score.dose_ug : null;
  });
  let bestSlot: number | null = null;
  doses.forEach((d, i) => {
    if (d !== null && (bestSlot === null || d < doses[bestSlot]!)) bestSlot = i;
  });
  const base = doses[slot] ?? null;
  const changes = doses.map((d) => (d === null || base === null || base <= 0 ? null : (100 * (d - base)) / base));
  return { changes, bestSlot };
}

/**
 * One comparison per route card, against the fastest. Null for the fastest
 * itself or when unknown. `titled` is for the card already named "Less
 * pollution", so it doesn't say "pollution" twice.
 */
export function vsFastest(
  score: RouteScore | null,
  fastest: RouteScore | null,
  titled = false,
  isLoop = false,
): { text: string; tone: "better" | "worse" | "same" } | null {
  const pct = reductionPct(fastest, score);
  if (pct === null) return null;
  const baseline = isLoop ? "shortest" : "fastest";
  if (Math.abs(pct) < SIMILAR_PCT) {
    return { text: titled ? `About the same as the ${baseline}` : "About the same to breathe", tone: "same" };
  }
  if (pct > 0) {
    return { text: titled ? `Breathe ${formatPct(pct)} less than on the ${baseline}` : `Breathe ${formatPct(pct)} less`, tone: "better" };
  }
  return { text: `Breathe ${formatPct(-pct)} more`, tone: "worse" };
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** Whole minutes, never "0 min" for a real trip. */
export function formatMinutes(seconds: number): string {
  return `${Math.max(1, Math.round(seconds / 60))} min`;
}

export function formatPct(pct: number): string {
  return pct < 1 ? "less than 1%" : `${Math.round(pct)}%`;
}

/** The route we recommend for this slot, if there is one to recommend. */
export function recommendedRouteId(summary: SlotSummary): string | null {
  switch (summary.kind) {
    case "different":
      // A tie, or no baseline to compare with: the fastest is the honest suggestion.
      return summary.reductionPct !== null && summary.reductionPct >= SIMILAR_PCT
        ? summary.lowest.route.route_id
        : summary.fastest.route.route_id;
    case "same_route":
      return summary.best.route.route_id;
    case "single_route":
      return summary.only.route.route_id;
    default:
      return null;
  }
}

/**
 * The answer, in a few words. Like a ride app: tell people what to do.
 */
export function headline(summary: SlotSummary, isLoop = false): string {
  const noun = isLoop ? "loop" : "route";
  const baseline = isLoop ? "shortest" : "fastest";
  switch (summary.kind) {
    case "no_routes":
      return isLoop ? "No loops found" : "No routes found";
    case "single_route":
      return isLoop ? "One loop found" : "One route found";
    case "no_scores":
      return "We can't compare pollution here";
    case "same_route":
      return `Take the ${baseline} ${noun}`;
    case "different":
      if (summary.reductionPct === null) return "We can't compare pollution here";
      if (summary.reductionPct < SIMILAR_PCT) return `Take the ${baseline} ${noun}`;
      return `Take the less polluted ${noun}`;
  }
}

/** The one line under the headline that says why. Numbers come only from the payload. */
export function subline(summary: SlotSummary, isLoop = false): string | null {
  const noun = isLoop ? "loop" : "route";
  const plural = isLoop ? "loops" : "routes";
  switch (summary.kind) {
    case "no_routes":
      return null;
    case "single_route":
      return `There's no other ${noun} to compare, but when you leave still matters.`;
    case "no_scores":
      return `There isn't enough air data, so ${plural} are sorted by time.`;
    case "same_route":
      return summary.missingCount > 0
        ? `You'd also breathe the least pollution on it, of the ${plural} we could check.`
        : "You'd also breathe the least pollution on it.";
    case "different": {
      if (summary.reductionPct === null) return `One ${noun} has no estimate, so ${plural} are sorted by time.`;
      if (summary.reductionPct < SIMILAR_PCT) return `You'd breathe about the same pollution on every ${noun}.`;
      const minutes = Math.round(summary.detourS / 60);
      return `Breathe ${formatPct(summary.reductionPct)} less pollution, ${minutes > 0 ? `${minutes} min longer` : "same time"}.`;
    }
  }
}

/** Shown only when a route the headline compares against could not be checked. */
export function coverageNote(summary: SlotSummary, isLoop = false): string | null {
  if (summary.kind !== "different" || summary.missingCount === 0) return null;
  return `We couldn't check the air on ${summary.missingCount} of ${summary.total} ${isLoop ? "loops" : "routes"}.`;
}

/** The strip's hint about a better time, or null. */
export function departureNote(best: BestDeparture | null): string | null {
  if (!best) return null;
  return `Leave at ${formatTimeIST(best.departureUtc)} to breathe ${formatPct(best.lowerByPct)} less`;
}

/** The running pace the server assumed, if it says (assumptions.run_speed_km_h). Never guessed. */
export function runPaceKmH(data: CompareResponse): number | null {
  const pace = data.assumptions.run_speed_km_h;
  return typeof pace === "number" && Number.isFinite(pace) && pace > 0 ? pace : null;
}

/** "Running times assume an easy 8 km/h pace." — the number only when the server states it. */
export function runPaceNote(data: CompareResponse): string {
  const pace = runPaceKmH(data);
  return pace !== null ? `Running times assume an easy ${pace} km/h pace.` : "Running times assume an easy, steady pace.";
}

/** PM2.5 from which CPCB calls the air "Poor" (91 µg/m³ and up). */
export const POOR_PM25 = 91;

/**
 * The lowest route-average PM2.5 among the routes scored at a departure, or
 * null when none is scored. When even this is Poor, every way of going
 * outside at that time is, so indoor options are worth offering.
 */
export function cleanestMeanAt(data: CompareResponse, slot: number): number | null {
  const means = (data.options[slot]?.scores ?? [])
    .map((s) => s.mean_pm25_ug_m3)
    .filter((m): m is number => m !== null && Number.isFinite(m));
  return means.length ? Math.min(...means) : null;
}
