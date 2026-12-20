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
import { useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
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
import { formatDistance, formatTimeIST } from "../lib/format";
import { BUNDLED_DEMO_LINK, googleMapsDirectionsUrl } from "../lib/tripLink";
import { morningLabel, schoolDeadlineUtc } from "../lib/tripDate";
import ExposureDetails from "./ExposureDetails";
import ArrivalPlanner from "./ArrivalPlanner";
import RouteOptions from "./RouteOptions";
import IndoorPlaces, { type IndoorState, type IndoorTrip } from "./IndoorPlaces";
import { pm25Band } from "../lib/aqi";
import { SnowmanBuilding } from "./Winter";
import TimeStrip from "./TimeStrip";
import Drawer, { type DrawerId } from "./Drawer";
import { doseSeries } from "../lib/exposure";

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
  /** Called when the user changes the school start time inside the verdict. */
  onSchoolStart?: (time: string) => void;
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
  /** What the side drawer shows, if anything; the answer opens its own extras there. */
  drawer?: DrawerId | null;
  onDrawer?: (drawer: DrawerId | null) => void;
  /** Where the time strip goes (the band under the map); without one it stays in the column. */
  stripSlot?: HTMLElement | null;
  /** Where the haze over the map goes; without one there is none. */
  hazeSlot?: HTMLElement | null;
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
  rate_limited: {
    title: "Too many requests right now.",
    action: "retry",
    hint: "Wait a few seconds, then compare again.",
  },
  quota: {
    title: "The route provider has reached its limit for now.",
    action: "none",
    hint: "Please try again later.",
  },
  upstream: { title: "A data provider didn't respond.", action: "retry", hint: "Try again in a moment." },
  no_snapshot: { title: "There's no air data to use right now.", action: "retry", hint: "Try again in a few minutes." },
  network: {
    title: "BreathRoute couldn't be reached.",
    action: "retry",
    hint: "Check your internet connection, then try again.",
  },
  timeout: { title: "The comparison took too long.", action: "retry", hint: "Try again in a moment." },
  malformed: { title: "We couldn't read the results.", action: "retry", hint: "Try again in a moment." },
  unknown: { title: "Something went wrong while comparing routes.", action: "retry", hint: "Try again in a moment." },
};

/**
 * What a friend reads in WhatsApp, before opening the link:
 * "India Gate to Lodhi Garden, running tomorrow at 06:00: Take the fastest route. You'd also breathe…"
 */
export function shareMessage(
  trip: string,
  mode: Mode,
  morning: string,
  time: string,
  head: string,
  why: string | null,
): string {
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
function TripActions(props: {
  coords: [number, number][];
  mode: Mode;
  minutes: string;
  paceNote: string;
  shareText: string;
}) {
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
          (mode === "run" ? `${paceNote} Google Maps shows a walking time for your ${minutes} run.` : null)}
      </p>
    </div>
  );
}

/** The time strip lives in the band under the map when there is one, else in place. */
function inSlot(slot: HTMLElement | null | undefined, content: ReactNode): ReactNode {
  const strip = <div className="answer-when">{content}</div>;
  return slot ? createPortal(strip, slot) : strip;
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
        {/* The shape of what's coming: the answer and route cards here, the morning under the map. */}
        <div className="results-skeleton" aria-hidden="true">
          {inSlot(
            props.stripSlot,
            <span className="skeleton-strip">
              {Array.from({ length: 8 }, (_, i) => (
                <span key={i} />
              ))}
            </span>,
          )}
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
    const showBundledDemo =
      props.canUseBundledDemo &&
      ["quota", "upstream", "no_snapshot", "network", "timeout", "rate_limited", "unknown", "malformed"].includes(
        compare.error.kind,
      );
    return (
      // The request ID is for whoever debugs the server, not for the person reading.
      <section
        className="panel-section results results-error"
        role="alert"
        data-request-id={compare.error.requestId ?? undefined}
      >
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
            <a className="button button-secondary" href={BUNDLED_DEMO_LINK}>
              Use sample data instead
            </a>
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
        <p className="results-error-title">
          {isLoop ? "No walkable loop was found from this point." : "No walkable route was found between these points."}
        </p>
        <p>
          {isLoop
            ? "Try moving the starting point closer to a street, or pick a shorter distance."
            : "Try moving the start or destination closer to a street."}
        </p>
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
        onSchoolStart={props.onSchoolStart}
        layout={school ? "verdict" : "drawer"}
        onApply={(departureSlot, routeId) => {
          props.onSlot(departureSlot);
          props.onSelectRoute(routeId);
        }}
      />
    ) : null;

  const indoorAvailable = !!(indoorBand && props.indoor && props.start);
  // Extras are one tap away in the drawer, never stacked under the answer.
  const extras: { id: DrawerId; label: string }[] = [
    ...(planner && !school ? [{ id: "arrive" as const, label: "Arrive by a set time" }] : []),
    ...(indoorAvailable ? [{ id: "indoor" as const, label: "Exercise indoors instead" }] : []),
    { id: "details", label: "What this means for you" },
  ];
  const onDrawer = props.onDrawer ?? (() => {});
  const close = () => onDrawer(null);

  // On a school walk, only show departures that can reach school before the bell (never post-bell times).
  const firstDep = data.options[0]?.departure_utc;
  const schoolDeadlineMs = school && firstDep ? schoolDeadlineUtc(firstDep, props.schoolStart!) : null;
  const shortestS = data.routes.length > 0 ? Math.min(...data.routes.map((r) => r.duration_s)) : 0;
  let visibleSlots: number[] | undefined;
  if (schoolDeadlineMs !== null) {
    const feasible = data.options
      .map((o, i) => ({ i, depMs: Date.parse(o.departure_utc) }))
      .filter(({ depMs }) => depMs + shortestS * 1000 <= schoolDeadlineMs)
      .map(({ i }) => i);
    const beforeBell = data.options
      .map((o, i) => ({ i, depMs: Date.parse(o.departure_utc) }))
      .filter(({ depMs }) => depMs < schoolDeadlineMs)
      .map(({ i }) => i);
    visibleSlots = feasible.length > 0 ? feasible : beforeBell;
  }

  // Haze in each slot of the morning: this route's smog relative to its own
  // cleanest and smokiest visible times, so the differences people choose between show.
  const doses = doseSeries(data, stripRouteId);
  const activeIndices = visibleSlots ?? doses.map((_, i) => i);
  const known = activeIndices.map((i) => doses[i]).filter((d): d is number => d !== null && d !== undefined);
  const lo = Math.min(...known);
  const hi = Math.max(...known);
  const haze = doses.map((d) =>
    d === null || known.length < 2 ? null : hi === lo ? 0.5 : 0.22 + (0.6 * (d - lo)) / (hi - lo),
  );

  // On a school walk, mark "Best" strictly among the visible pre-bell slots.
  let stripBestSlot = times.bestSlot;
  if (visibleSlots) {
    let bestDose = Number.POSITIVE_INFINITY;
    stripBestSlot = null;
    for (const i of visibleSlots) {
      const d = doses[i];
      if (d !== null && d !== undefined && d < bestDose) {
        bestDose = d;
        stripBestSlot = i;
      }
    }
  }

  // 0 at this route's cleanest time, 1 at its smokiest.
  const selectedHaze = haze[slot] == null ? null : (haze[slot]! - 0.22) / 0.6;

  return (
    <div className="answer results-ready" data-school={school || undefined}>
      <div className="answer-verdict">
        {/* A school walk's answer is getting there before school starts, so it leads. */}
        {props.isMystery ? (
          // A mystery run's answer is when to set off on the loop we found.
          <div className="decision mystery" aria-live="polite">
            <div className="mystery-top">
              <span className="mystery-label">Mystery {mysteryTargetLabel} run</span>
              {props.onShuffleMystery && (
                <button type="button" className="text-button mystery-shuffle" onClick={props.onShuffleMystery}>
                  Shuffle another loop
                </button>
              )}
            </div>
            <h2 id="headline" className="decision-headline">
              {mysteryRec ? `Leave at ${formatTimeIST(mysteryRec.departure_utc)} IST` : headline(summary, isLoop)}
            </h2>
            <p className="decision-why">
              {mysteryRec
                ? `${mysteryRec.distance_m !== null ? `${formatDistance(mysteryRec.distance_m)}, about ` : "About "}${formatMinutes(mysteryRec.duration_s)}. The least smog of any start time in your window${
                    mysteryRec.mean_pm25_ug_m3 !== null
                      ? ` (${pm25Band(mysteryRec.mean_pm25_ug_m3)?.label.toLowerCase()} air)`
                      : ""
                  }. ${
                    mystery &&
                    mysteryEarliest &&
                    mystery.reduction_vs_earliest_pct !== null &&
                    !mystery.similar_to_earliest &&
                    mystery.reduction_vs_earliest_pct > 0
                      ? `${formatPct(mystery.reduction_vs_earliest_pct)} less than starting at ${formatTimeIST(mysteryEarliest.departure_utc)}.`
                      : "About the same air across these start times."
                  }`
                : "We couldn't compare air across departure times, so we picked the shortest loop."}
            </p>
            {props.isFixtureData && (
              <p className="decision-caution">
                Sample data reuses saved India Gate loops; live mode discovers new routes on each shuffle.
              </p>
            )}
          </div>
        ) : school && planner ? (
          <div className="decision">{planner}</div>
        ) : (
          <div className="decision" aria-live="polite">
            {/* Keyed on the time, so a new answer visibly arrives when the time changes. */}
            <div key={slot} className="decision-body">
              <h2 id="headline" className="decision-headline">
                {headline(summary, isLoop)}
              </h2>
              {why && <p className="decision-why">{why}</p>}
              {coverage && <p className="decision-caution">{coverage}</p>}
              {allRough && (
                <p className="decision-caution">
                  {isLoop
                    ? "Rough estimates: there are few air stations near these loops."
                    : "Rough estimates: there are few air stations near these routes."}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {inSlot(
        props.stripSlot,
        // With no estimates at any time (or no pre-bell departures on a school walk) there is nothing to choose between.
        stripBestSlot !== null && (!visibleSlots || visibleSlots.length > 0) && (
          <TimeStrip
            data={data}
            slot={slot}
            changes={times.changes}
            bestSlot={stripBestSlot}
            center={props.center}
            // The overall best time ignores when school starts, so a school walk doesn't suggest it.
            advice={!school && best && adviceText ? { text: adviceText, slot: best.slot } : null}
            morning={morningLabel(data.options[0]!.departure_utc)}
            haze={haze}
            visibleSlots={visibleSlots}
            beforeBell={school ? props.schoolStart : null}
            onSlot={props.onSlot}
          />
        ),
      )}

      <div className="answer-routes">
        <RouteOptions
          data={data}
          option={option}
          suggestedRouteId={suggestedId}
          selectedRouteId={selectedRouteId}
          showQuality={!allRough}
          onSelect={props.onSelectRoute}
        />
      </div>

      <div className="answer-go">
        <TripActions
          coords={data.routes.find((r) => r.route_id === stripRouteId)?.geometry.coordinates ?? []}
          minutes={formatMinutes(data.routes.find((r) => r.route_id === stripRouteId)?.duration_s ?? 0)}
          paceNote={runPaceNote(data)}
          mode={props.mode}
          shareText={shareMessage(
            props.tripName,
            props.mode,
            morningLabel(option.departure_utc),
            formatTimeIST(option.departure_utc),
            headline(summary, isLoop),
            why,
          )}
        />
        <ul className="answer-extras" aria-label="More about this trip">
          {extras.map((extra) => (
            <li key={extra.id}>
              <button
                type="button"
                className="answer-extra"
                aria-haspopup="dialog"
                aria-expanded={props.drawer === extra.id}
                onClick={() => onDrawer(props.drawer === extra.id ? null : extra.id)}
              >
                {extra.label}
              </button>
            </li>
          ))}
        </ul>
      </div>

      {/* The map hazes over at smoggier times and clears at the cleanest: the same haze as the strip. */}
      {props.hazeSlot &&
        selectedHaze !== null &&
        createPortal(
          <div className="map-haze" style={{ "--fog": selectedHaze.toFixed(3) } as CSSProperties} aria-hidden="true" />,
          props.hazeSlot,
        )}

      {props.drawer === "arrive" && planner && !school && (
        <Drawer title="Arrive by a set time" onClose={close}>
          <div className="drawer-section">{planner}</div>
        </Drawer>
      )}
      {props.drawer === "indoor" && indoorBand && props.indoor && props.start && (
        <Drawer title="Exercise indoors instead" onClose={close}>
          <div className="drawer-section">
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
          </div>
        </Drawer>
      )}
      {props.drawer === "details" && (
        <Drawer title="What this means for you" onClose={close}>
          <div className="drawer-section">
            <ExposureDetails
              data={data}
              slot={slot}
              routeId={stripRouteId}
              validation={props.validation}
              onSlot={props.onSlot}
            />
          </div>
        </Drawer>
      )}
    </div>
  );
}
