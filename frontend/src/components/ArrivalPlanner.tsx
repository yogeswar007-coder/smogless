/**
 * "Need to arrive by a set time?": folded away under the answer. Pick a
 * deadline and it names the departure and route, among everything that gets
 * there in time, with the least smog (M2's arrival plans from /v1/compare).
 *
 * School walk: opens on its own, already set to when school starts, and
 * speaks of the school instead of a deadline.
 */
import { useEffect, useState } from "react";
import type { CompareResponse } from "../api/types";
import { routeRole } from "../lib/compare";
import { formatDateIST, formatTimeIST } from "../lib/format";
import { SCHOOL_TIMES } from "../lib/tripDate";

interface Props {
  data: CompareResponse;
  selectedSlot: number;
  selectedRouteId: string | null;
  onApply: (slot: number, routeId: string) => void;
  /** School walk: when school starts, IST "HH:MM". Null or absent for an ordinary trip. */
  schoolStart?: string | null;
  /** Called when the user changes the school start time inside the verdict. */
  onSchoolStart?: (time: string) => void;
  /**
   * fold: a disclosure of its own (default). drawer: just the plan, for a
   * drawer with its own title. verdict: the plan as the answer itself, for a
   * school run: "Leave at 06:30" as the headline.
   */
  layout?: "fold" | "drawer" | "verdict";
}

/**
 * A school walk's plan: the arrival deadline at the start of school
 * (IST "HH:MM") on the compared morning, with the slot and route it recommends.
 * Null when there is no such deadline or no usable recommendation.
 */
export function schoolPlan(
  data: CompareResponse,
  schoolStart: string,
): { deadline: string; slot: number; routeId: string } | null {
  const firstDeparture = data.options[0]?.departure_utc ?? "";
  const plan = (data.arrival_plans ?? []).find(
    (p) =>
      formatTimeIST(p.arrival_deadline_utc) === schoolStart &&
      formatDateIST(p.arrival_deadline_utc) === formatDateIST(firstDeparture),
  );
  if (!plan) return null;
  const choice = plan.recommended;
  const slot = choice
    ? data.options.findIndex((o) => Date.parse(o.departure_utc) === Date.parse(choice.departure_utc))
    : -1;
  const usable = choice && slot >= 0 && data.routes.some((r) => r.route_id === choice.route_id);
  return { deadline: plan.arrival_deadline_utc, slot: usable ? slot : -1, routeId: usable ? choice.route_id : "" };
}

function localTimeLabel(timestamp: string, firstDeparture: string): string {
  const time = formatTimeIST(timestamp);
  return formatDateIST(timestamp) === formatDateIST(firstDeparture) ? time : `${formatDateIST(timestamp)}, ${time}`;
}

export default function ArrivalPlanner({
  data,
  selectedSlot,
  selectedRouteId,
  onApply,
  schoolStart = null,
  onSchoolStart,
  layout = "fold",
}: Props) {
  const plans = data.arrival_plans ?? [];
  const firstDeparture = data.options[0]?.departure_utc ?? "";
  const school = !!schoolStart;
  // On a school walk, only offer school bell times on the compared morning — never 10:30 or 11:00.
  const schoolPlans = school
    ? plans.filter(
        (item) =>
          formatDateIST(item.arrival_deadline_utc) === formatDateIST(firstDeparture) &&
          SCHOOL_TIMES.includes(formatTimeIST(item.arrival_deadline_utc)),
      )
    : [];
  const selectablePlans = school && schoolPlans.length > 0 ? schoolPlans : plans;

  // A school walk starts on the deadline matching the start of school, on the compared morning.
  const [deadline, setDeadline] = useState(
    (schoolStart ? schoolPlan(data, schoolStart)?.deadline : undefined) ??
      (school
        ? selectablePlans[0]?.arrival_deadline_utc
        : plans.find((plan) => Date.parse(plan.arrival_deadline_utc) === Date.parse(firstDeparture) + 120 * 60_000)
            ?.arrival_deadline_utc) ??
      selectablePlans.find((plan) => plan.recommended)?.arrival_deadline_utc ??
      selectablePlans[0]?.arrival_deadline_utc ??
      "",
  );

  useEffect(() => {
    if (!schoolStart) return;
    const match = schoolPlan(data, schoolStart)?.deadline;
    if (match) setDeadline(match);
  }, [data, schoolStart]);

  const plan = selectablePlans.find((item) => item.arrival_deadline_utc === deadline) ?? selectablePlans[0];
  if (!plan) return null;

  const choice = plan.recommended;
  const slot = choice
    ? data.options.findIndex((option) => Date.parse(option.departure_utc) === Date.parse(choice.departure_utc))
    : -1;
  const score = slot < 0 ? null : data.options[slot]?.scores.find((item) => item.route_id === choice?.route_id);
  const usable = choice && slot >= 0 && data.routes.some((route) => route.route_id === choice.route_id);
  const selected = usable && slot === selectedSlot && choice.route_id === selectedRouteId;
  const by = localTimeLabel(plan.arrival_deadline_utc, firstDeparture);
  /** "there" on an ordinary trip, "to school" on a school walk. */
  const toPlace = school ? "to school" : "there";

  let routeName = "the route";
  if (usable && data.routes.length > 1) {
    const role = routeRole(choice.route_id, data.options[slot]);
    routeName =
      role === "fastest" || role === "both"
        ? "the fastest route"
        : role === "lower"
          ? "the less polluted route"
          : "another route";
  }

  const latest = plan.latest_feasible;
  let comparison: string | null = null;
  if (usable && latest && plan.reduction_vs_latest_pct !== null) {
    const latestTime = formatTimeIST(latest.departure_utc);
    if (latest.departure_utc === choice.departure_utc && latest.route_id === choice.route_id) {
      comparison = "It's also the latest you can leave and still make it.";
    } else if (plan.similar_to_latest) {
      comparison = `Leaving as late as ${latestTime} would mean about the same smog.`;
    } else {
      comparison = `That's ${Math.round(plan.reduction_vs_latest_pct)}% less smog than leaving as late as ${latestTime}.`;
    }
  }

  const handleDeadlineChange = (nextDeadline: string) => {
    setDeadline(nextDeadline);
    if (!school) return;
    const nextTime = formatTimeIST(nextDeadline);
    onSchoolStart?.(nextTime);
    const nextPlan = schoolPlan(data, nextTime);
    if (nextPlan && nextPlan.slot >= 0) onApply(nextPlan.slot, nextPlan.routeId);
  };

  const control = (
    <label className="arrive-by-control" htmlFor="arrival-deadline">
      {school ? "School starts at" : "Arrive by"}
      <select id="arrival-deadline" value={plan.arrival_deadline_utc} onChange={(event) => handleDeadlineChange(event.target.value)}>
        {selectablePlans.map((item) => (
          <option key={item.arrival_deadline_utc} value={item.arrival_deadline_utc}>
            {localTimeLabel(item.arrival_deadline_utc, firstDeparture)}
          </option>
        ))}
      </select>
    </label>
  );

  // The plan as the answer: the time to leave is the headline, the rest one line under it.
  if (layout === "verdict") {
    return (
      <div className="arrive-by" data-layout="verdict" data-school={school || undefined}>
        {control}
        <div className="arrive-by-result" aria-live="polite">
          {usable ? (
            <>
              <h2 id="headline" className="decision-headline">
                Leave at {formatTimeIST(choice.departure_utc)}
              </h2>
              <p className="decision-why">
                Take {routeName} and you&rsquo;d {school ? "reach school" : "arrive"} about{" "}
                {localTimeLabel(choice.arrival_utc, firstDeparture)}. {comparison}
              </p>
              {score?.quality === "limited" && (
                <p className="decision-caution">Rough estimate: there are few air stations near this route.</p>
              )}
              {!selected && (
                <button type="button" className="button button-secondary" onClick={() => onApply(slot, choice.route_id)}>
                  Show this plan
                </button>
              )}
            </>
          ) : (
            <>
              <h2 id="headline" className="decision-headline">
                {plan.reason === "no_feasible_departure" ? `None of these times gets you ${toPlace} by ${by}` : "No estimate to plan with"}
              </h2>
              <p className="decision-why">
                {plan.reason === "no_feasible_departure"
                  ? "Choose a later time, or leave earlier than these."
                  : `There's no usable pollution estimate for the routes that get you ${toPlace} by ${by}.`}
              </p>
            </>
          )}
        </div>
      </div>
    );
  }

  const body = (
    <div className="arrive-by-body">
      {control}
      <div className="arrive-by-result" aria-live="polite">
        {usable ? (
          <>
            <p className="arrive-by-answer">
              <strong>Leave at {formatTimeIST(choice.departure_utc)}</strong> on {routeName}. You'd{" "}
              {school ? "reach school" : "arrive"} about {localTimeLabel(choice.arrival_utc, firstDeparture)}
              {school ? `, before school starts at ${by}.` : "."}
            </p>
            <p className="arrive-by-why">
              {plan.scored_feasible_count > 1
                ? `Of every route and start time that gets you ${toPlace} by ${by}, this one means breathing the least smog.`
                : `It's the only way we could check that gets you ${toPlace} by ${by}.`}
              {comparison && ` ${comparison}`}
            </p>
            {(score?.quality === "limited" || plan.scored_feasible_count < plan.feasible_count) && (
              <p className="arrive-by-note">
                {score?.quality === "limited" && "Rough estimate: there are few air stations near this route. "}
                {plan.scored_feasible_count < plan.feasible_count &&
                  "Some ways of getting there had no pollution estimate."}
              </p>
            )}
            <button
              type="button"
              className="button button-secondary"
              aria-pressed={!!selected}
              onClick={() => onApply(slot, choice.route_id)}
            >
              {selected ? "Showing this plan" : "Use this plan"}
            </button>
          </>
        ) : (
          <p className="arrive-by-why">
            {plan.reason === "no_feasible_departure"
              ? `None of these start times gets you ${toPlace} by ${by}. Choose a later time.`
              : `There's no usable pollution estimate for the routes that get you ${toPlace} by ${by}.`}
          </p>
        )}
      </div>
    </div>
  );

  if (layout === "drawer") {
    return (
      <div className="arrive-by" data-layout="drawer" data-school={school || undefined}>
        {body}
      </div>
    );
  }
  return (
    <details className="arrive-by" open={school || undefined} data-school={school || undefined}>
      <summary>{school ? "Getting to school on time" : "Need to arrive by a set time?"}</summary>
      {body}
    </details>
  );
}
