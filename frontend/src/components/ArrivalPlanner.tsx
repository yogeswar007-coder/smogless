/**
 * "Need to arrive by a set time?": folded away under the answer. Pick a
 * deadline and it names the departure and route, among everything that gets
 * there in time, with the least smog (M2's arrival plans from /v1/compare).
 */
import { useState } from "react";
import type { CompareResponse } from "../api/types";
import { routeRole } from "../lib/compare";
import { formatDateIST, formatTimeIST } from "../lib/format";

interface Props {
  data: CompareResponse;
  selectedSlot: number;
  selectedRouteId: string | null;
  onApply: (slot: number, routeId: string) => void;
}

function localTimeLabel(timestamp: string, firstDeparture: string): string {
  const time = formatTimeIST(timestamp);
  return formatDateIST(timestamp) === formatDateIST(firstDeparture) ? time : `${formatDateIST(timestamp)}, ${time}`;
}

export default function ArrivalPlanner({ data, selectedSlot, selectedRouteId, onApply }: Props) {
  const plans = data.arrival_plans ?? [];
  const firstDeparture = data.options[0]?.departure_utc ?? "";
  const [deadline, setDeadline] = useState(
    plans.find((plan) => Date.parse(plan.arrival_deadline_utc) === Date.parse(firstDeparture) + 120 * 60_000)?.arrival_deadline_utc ??
      plans.find((plan) => plan.recommended)?.arrival_deadline_utc ?? plans[0]?.arrival_deadline_utc ?? "",
  );
  const plan = plans.find((item) => item.arrival_deadline_utc === deadline);
  if (!plan) return null;

  const choice = plan.recommended;
  const slot = choice ? data.options.findIndex((option) => Date.parse(option.departure_utc) === Date.parse(choice.departure_utc)) : -1;
  const score = slot < 0 ? null : data.options[slot]?.scores.find((item) => item.route_id === choice?.route_id);
  const usable = choice && slot >= 0 && data.routes.some((route) => route.route_id === choice.route_id);
  const selected = usable && slot === selectedSlot && choice.route_id === selectedRouteId;
  const by = localTimeLabel(plan.arrival_deadline_utc, firstDeparture);

  let routeName = "the route";
  if (usable && data.routes.length > 1) {
    const role = routeRole(choice.route_id, data.options[slot]);
    routeName = role === "fastest" || role === "both" ? "the fastest route" : role === "lower" ? "the less polluted route" : "another route";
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

  return (
    <details className="arrive-by">
      <summary>Need to arrive by a set time?</summary>
      <div className="arrive-by-body">
        <label className="arrive-by-control" htmlFor="arrival-deadline">
          Arrive by
          <select id="arrival-deadline" value={deadline} onChange={(event) => setDeadline(event.target.value)}>
            {plans.map((item) => (
              <option key={item.arrival_deadline_utc} value={item.arrival_deadline_utc}>
                {localTimeLabel(item.arrival_deadline_utc, firstDeparture)}
              </option>
            ))}
          </select>
        </label>
        <div className="arrive-by-result" aria-live="polite">
          {usable ? (
            <>
              <p className="arrive-by-answer">
                <strong>Leave at {formatTimeIST(choice.departure_utc)}</strong> on {routeName}. You'd arrive about{" "}
                {localTimeLabel(choice.arrival_utc, firstDeparture)}.
              </p>
              <p className="arrive-by-why">
                {plan.scored_feasible_count > 1
                  ? `Of every route and start time that gets you there by ${by}, this one means breathing the least smog.`
                  : `It's the only way we could check that gets you there by ${by}.`}
                {comparison && ` ${comparison}`}
              </p>
              {(score?.quality === "limited" || plan.scored_feasible_count < plan.feasible_count) && (
                <p className="arrive-by-note">
                  {score?.quality === "limited" && "Rough estimate: there are few air stations near this route. "}
                  {plan.scored_feasible_count < plan.feasible_count && "Some ways of getting there had no pollution estimate."}
                </p>
              )}
              <button type="button" className="button button-secondary" aria-pressed={!!selected} onClick={() => onApply(slot, choice.route_id)}>
                {selected ? "Showing this plan" : "Use this plan"}
              </button>
            </>
          ) : (
            <p className="arrive-by-why">
              {plan.reason === "no_feasible_departure"
                ? `None of these start times gets you there by ${by}. Choose a later time.`
                : `There's no usable pollution estimate for the routes that get you there by ${by}.`}
            </p>
          )}
        </div>
      </div>
    </details>
  );
}
