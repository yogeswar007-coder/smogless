/**
 * The results area. It owns every state a comparison can be in, so there is
 * always a deliberately designed screen: loading, each failure, each data
 * situation, and results.
 *
 * On success it reads answer first: what to take and why in one line, the
 * routes to pick from, then when to leave (the time strip). Extras fold away
 * or appear only when they help: an arrival deadline, indoor places when every
 * route is Poor air, and the modelling behind the numbers.
 */
import "./RouteComparison.css";
import { useState } from "react";
import type { ApiErrorKind } from "../api/client";
import type { LonLat, Mode, ValidationReport } from "../api/types";
import type { CompareState } from "../state";
import {
  POOR_PM25,
  bestDepartureFor,
  cleanestMeanAt,
  coverageNote,
  formatMinutes,
  formatPct,
  formatTargetKm,
  runPaceNote,
  departureNote,
  headline,
  recommendedRouteId,
  subline,
  summarizeSlot,
  timeComparison,
} from "../lib/compare";
import { formatDose } from "../lib/exposure";
import { formatDistance, formatPm25, formatTimeIST } from "../lib/format";
import { BUNDLED_DEMO_LINK, googleMapsDirectionsUrl } from "../lib/tripLink";
import { morningLabel } from "../lib/tripDate";
import ExposureDetails from "./ExposureDetails";
import ArrivalPlanner from "./ArrivalPlanner";
import RouteOptions from "./RouteOptions";
import IndoorPlaces, { type IndoorState, type IndoorTrip } from "./IndoorPlaces";
import { pm25Band } from "../lib/aqi";
import { SnowmanBuilding } from "./Winter";
import TimeStrip from "./TimeStrip";

interface RouteComparisonProps {
  compare: CompareState;
  slot: number;
  selectedRouteId: string | null;
  canUseDemo: boolean;
  canUseBundledDemo: boolean;
  /** True when comparing round-trip loops instead of point-to-point routes. */
  isLoop?: boolean;
  /** True when discovering a Mystery Run loop with an optimized departure time. */
  isMystery?: boolean;
  targetDistanceM?: number;
  isFixtureData?: boolean;
  onShuffleMystery?: () => void;
  /** [lon, lat] of the pilot zone, for daylight on the time strip. */
  center: [number, number];
  mode: Mode;
  /** School walk: when school starts (IST "HH:MM"), or null. The arrival plan opens on it. */
  schoolStart: string | null;
  /** "India Gate to Lodhi Garden", for the shared message. */
  tripName: string;
  /** M1's station hold-out test, from /v1/context; null when not run. */
  validation: ValidationReport | null;
  /** Start of the trip, for indoor places nearby. */
  start: LonLat | null;
  indoor: IndoorState | null;
  /** Indoor places whose path is shown, and those paths once loaded. */
  selectedIndoor: string[];
  indoorTrips: Record<string, IndoorTrip>;
  onToggleIndoor: (id: string) => void;
  onSlot: (slot: number) => void;
  onSelectRoute: (routeId: string) => void;
  onRetry: () => void;
  onDemoTrip: () => void;
}

/**
 * What went wrong, in the user's terms, and what to do next. A `hint`
 * replaces the server's message where that message is written for developers.
 */
const RECOVERY: Record<ApiErrorKind, { title: string; action: "retry" | "demo" | "none"; hint?: string }> = {
  bad_request: { title: "Those trip details were not accepted.", action: "none" },
  unsupported: { title: "This trip can't be compared yet.", action: "demo" },
  no_routes: {
    title: "No walkable route was found between these points.",
    action: "none",
    hint: "Try moving the start or destination closer to a street.",
  },
  demo_only: {
    title: "The demo only covers the sample trip.",
    action: "demo",
    hint: "Try the sample trip to see how it works. Other trips need live data.",
  },
  rate_limited: { title: "Too many requests right now.", action: "retry", hint: "Wait a few seconds, then compare again." },
  quota: {
    title: "The route provider has reached its limit for now.",
    action: "none",
    hint: "Please try again later.",
  },
  upstream: { title: "A data provider didn't respond.", action: "retry", hint: "Try again in a moment." },
  no_snapshot: { title: "There's no air data to use right now.", action: "retry", hint: "Try again in a few minutes." },
  network: { title: "BreathRoute couldn't be reached.", action: "retry", hint: "Check your internet connection, then try again." },
  timeout: { title: "The comparison took too long.", action: "retry", hint: "Try again in a moment." },
  malformed: { title: "We couldn't read the results.", action: "retry", hint: "Try again in a moment." },
  unknown: { title: "Something went wrong while comparing routes.", action: "retry", hint: "Try again in a moment." },
};

/**
 * What a friend reads in WhatsApp, before opening the link:
 * "India Gate to Lodhi Garden, running tomorrow at 06:00: Take the fastest route. You'd also breathe…"
 */
export function shareMessage(trip: string, mode: Mode, morning: string, time: string, head: string, why: string | null): string {
  const doing = { walk: "walking", run: "running", cycle: "cycling" }[mode];
  const when = morning === "today" || morning === "tomorrow" ? `${morning} at ${time}` : `on ${morning} at ${time}`;
  return `${trip}, ${doing} ${when}: ${head}.${why ? ` ${why}` : ""}`;
}

// ---------------------------------------------------------------------------
// After choosing: go, or send it to someone
// ---------------------------------------------------------------------------

/**
 * Hands the picked route to Google Maps for turn-by-turn directions, and
 * shares the trip link (the phone's share sheet, so WhatsApp; or a copy).
 */
function TripActions(props: { coords: [number, number][]; mode: Mode; minutes: string; paceNote: string; shareText: string }) {
  const { coords, mode, minutes, paceNote, shareText } = props;
  const [shareStatus, setShareStatus] = useState<string | null>(null);
  const directions = googleMapsDirectionsUrl(coords, mode);

  async function share() {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: "BreathRoute", text: shareText, url });
      } catch {
        // Closing the share sheet is not an error worth showing.
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setShareStatus("Link copied");
    } catch {
      setShareStatus("Couldn't copy. Copy the address bar instead.");
    }
  }

  return (
    <div className="trip-go">
      <div className="trip-go-buttons">
        {directions && (
          <a className="button button-primary trip-go-directions" href={directions} target="_blank" rel="noreferrer">
            Directions in Google Maps
          </a>
        )}
        <button type="button" className="button button-secondary" onClick={share}>
          Share trip
        </button>
      </div>
      <p className="trip-go-note" role="status">
        {shareStatus ??
          (mode === "run"
            ? `${paceNote} Google Maps has no running mode, so it shows walking time, longer than your ${minutes} run. It follows your route but may adjust it slightly.`
            : "Directions follow the route you picked. Google may adjust it slightly.")}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function RouteComparison(props: RouteComparisonProps) {
  const { compare, slot, selectedRouteId } = props;

  if (compare.status === "idle") return null;

  if (compare.status === "loading") {
    return (
      <section className="panel-section results" aria-busy="true" aria-live="polite">
        <div className="results-loading">
          <SnowmanBuilding />
          <p>
            {props.isMystery
              ? "Discovering a fresh loop and finding the cleanest time to run…"
              : props.isLoop
                ? "Finding loops and checking the air for every departure time…"
                : "Finding routes and checking the air for every departure time…"}
          </p>
        </div>
        {/* The shape of what's coming: time strip, answer, route cards. */}
        <div className="results-skeleton" aria-hidden="true">
          <span className="skeleton-strip">
            {Array.from({ length: 8 }, (_, i) => (
              <span key={i} />
            ))}
          </span>
          <span className="skeleton-headline" />
          <span className="skeleton-line" />
          <span className="skeleton-card" />
          <span className="skeleton-card" />
        </div>
      </section>
    );
  }

  if (compare.status === "error") {
    const recovery = RECOVERY[compare.error.kind];
    const showRetry = recovery.action === "retry";
    const showDemo = recovery.action !== "none" && props.canUseDemo;
    const showBundledDemo = props.canUseBundledDemo && ["quota", "upstream", "no_snapshot", "network", "timeout", "rate_limited", "unknown", "malformed"].includes(compare.error.kind);
    return (
      // The request ID is for whoever debugs the server, not for the person reading.
      <section className="panel-section results results-error" role="alert" data-request-id={compare.error.requestId ?? undefined}>
        <p className="results-error-title">{recovery.title}</p>
        <p>
          {compare.error.kind === "rate_limited" && compare.error.retryAfterS
            ? `Wait ${compare.error.retryAfterS} seconds, then compare again.`
            : (recovery.hint ?? compare.error.message)}
        </p>
        <div className="results-error-actions">
          {showRetry && (
            <button type="button" className="button button-secondary" onClick={props.onRetry}>
              Compare again
            </button>
          )}
          {showDemo && (
            <button type="button" className="button button-secondary" onClick={props.onDemoTrip}>
              Try the sample trip
            </button>
          )}
          {showBundledDemo && (
            <a className="button button-secondary" href={BUNDLED_DEMO_LINK}>Use sample data instead</a>
          )}
        </div>
        {!showRetry && !showDemo && !showBundledDemo && !recovery.hint && (
          <p>
            {props.isMystery
              ? "Change the starting point or distance above, then try again."
              : props.isLoop
                ? "Change the starting point, distance or travel mode above, then compare again."
                : "Change the start, destination or travel mode above, then compare again."}
          </p>
        )}
      </section>
    );
  }

  const { data } = compare;
  const isLoop = data.trip_type === "loop";
  const option = data.options[slot];
  const summary = summarizeSlot(data, slot);

  if (summary.kind === "no_routes" || !option) {
    return (
      <section className="panel-section results" role="status">
        <p className="results-error-title">{isLoop ? "No walkable loop was found from this point." : "No walkable route was found between these points."}</p>
        <p>{isLoop ? "Try moving the starting point closer to a street, or pick a shorter distance." : "Try moving the start or destination closer to a street."}</p>
      </section>
    );
  }

  const suggestedId = recommendedRouteId(summary);
  // The strip follows the route the person picked, falling back to the suggestion.
  const stripRouteId =
    data.routes.find((r) => r.route_id === selectedRouteId)?.route_id ?? suggestedId ?? data.routes[0]!.route_id;
  const times = timeComparison(data, stripRouteId, slot);
  const best = bestDepartureFor(data, stripRouteId, slot);
  const adviceText = departureNote(best);
  const why = subline(summary, isLoop);
  const coverage = coverageNote(summary, isLoop);
  // When every estimate is rough, say it once here instead of on every card.
  const allRough = option.scores.length > 0 && option.scores.every((sc) => sc.quality === "limited");
  // Indoor places only when even the cleanest way outside is Poor air or worse.
  const cleanest = cleanestMeanAt(data, slot);
  const indoorBand = cleanest !== null && cleanest >= POOR_PM25 ? pm25Band(cleanest) : null;

  const mystery = props.isMystery ? data.optimized_departure : undefined;
  const mysteryRec = mystery?.recommended ?? null;
  const mysteryEarliest = mystery?.earliest_best ?? null;
  const mysteryTargetLabel = formatTargetKm(props.targetDistanceM ?? data.target_distance_m ?? 5000);

  const school = !isLoop && !!props.schoolStart;
  const planner =
    Array.isArray(data.arrival_plans) && data.arrival_plans.length > 0 ? (
      <ArrivalPlanner
        key={compare.requestId}
        data={data}
        selectedSlot={slot}
        selectedRouteId={selectedRouteId}
        schoolStart={isLoop ? null : props.schoolStart}
        onApply={(departureSlot, routeId) => {
          props.onSlot(departureSlot);
          props.onSelectRoute(routeId);
        }}
      />
    ) : null;

  return (
    <section className="panel-section results results-ready" aria-labelledby="headline">
      {props.isMystery && (
        <div className="mystery-card" aria-live="polite">
          <div className="mystery-card-top">
            <span className="mystery-card-eyebrow">Mystery {mysteryTargetLabel} run</span>
            {props.onShuffleMystery && (
              <button type="button" className="text-button mystery-shuffle" onClick={props.onShuffleMystery}>
                Shuffle another loop
              </button>
            )}
          </div>
          {mysteryRec ? (
            <>
              <p className="mystery-card-answer">
                <strong>Leave at {formatTimeIST(mysteryRec.departure_utc)} IST</strong>
                {mysteryRec.distance_m !== null && ` · ${formatDistance(mysteryRec.distance_m)}`}
                {` · ${formatMinutes(mysteryRec.duration_s)}`}
              </p>
              <p className="mystery-card-why">
                Lowest estimated PM2.5 in this window ({formatDose(mysteryRec.dose_ug)} breathed in
                {mysteryRec.mean_pm25_ug_m3 !== null ? `, ${formatPm25(mysteryRec.mean_pm25_ug_m3)} avg` : ""}).{" "}
                {mystery &&
                mysteryEarliest &&
                mystery.reduction_vs_earliest_pct !== null &&
                !mystery.similar_to_earliest &&
                mystery.reduction_vs_earliest_pct > 0
                  ? `${formatPct(mystery.reduction_vs_earliest_pct)} less than starting at ${formatTimeIST(mysteryEarliest.departure_utc)}.`
                  : "About the same air across these start times."}
              </p>
            </>
          ) : (
            <p className="mystery-card-why">
              We couldn't compare air across departure times, so we picked the shortest loop.
            </p>
          )}
          {props.isFixtureData && (
            <p className="mystery-card-note">
              Sample data reuses saved India Gate loops; live mode discovers new routes on each shuffle.
            </p>
          )}
        </div>
      )}

      <div className="decision" aria-live="polite">
        {/* Keyed on the time, so a new answer visibly arrives when the time changes. */}
        <div key={slot} className="decision-body">
          <h2 id="headline" className="decision-headline">
            {headline(summary, isLoop)}
          </h2>
          {why && <p className="decision-why">{why}</p>}
          {coverage && <p className="decision-caution">{coverage}</p>}
          {allRough && <p className="decision-caution">{isLoop ? "Rough estimates: there are few air stations near these loops." : "Rough estimates: there are few air stations near these routes."}</p>}
        </div>
      </div>

      {/* A school walk's answer is getting there before school starts, so it comes first. */}
      {school && planner}

      <RouteOptions
        data={data}
        option={option}
        suggestedRouteId={suggestedId}
        selectedRouteId={selectedRouteId}
        showQuality={!allRough}
        onSelect={props.onSelectRoute}
      />

      {/* With no estimates at any time there is nothing to choose between. */}
      {times.bestSlot !== null && (
        <TimeStrip
          data={data}
          slot={slot}
          changes={times.changes}
          bestSlot={times.bestSlot}
          center={props.center}
          // The overall best time ignores when school starts, so a school walk doesn't suggest it.
          advice={!school && best && adviceText ? { text: adviceText, slot: best.slot } : null}
          morning={morningLabel(data.options[0]!.departure_utc)}
          onSlot={props.onSlot}
        />
      )}

      {!school && planner}

      <TripActions
        coords={data.routes.find((r) => r.route_id === stripRouteId)?.geometry.coordinates ?? []}
        minutes={formatMinutes(data.routes.find((r) => r.route_id === stripRouteId)?.duration_s ?? 0)}
        paceNote={runPaceNote(data)}
        mode={props.mode}
        shareText={shareMessage(props.tripName, props.mode, morningLabel(option.departure_utc), formatTimeIST(option.departure_utc), headline(summary, isLoop), why)}
      />

      {indoorBand && props.indoor && props.start && (
        <IndoorPlaces
          state={props.indoor}
          start={props.start}
          band={indoorBand}
          selectedIds={props.selectedIndoor}
          trips={props.indoorTrips}
          slot={slot}
          mode={props.mode}
          onToggle={props.onToggleIndoor}
        />
      )}

      <ExposureDetails data={data} slot={slot} routeId={stripRouteId} validation={props.validation} onSlot={props.onSlot} />
    </section>
  );
}
