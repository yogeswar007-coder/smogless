import { useState } from "react";
import type { CompareResponse } from "../api/types";
import { formatDose } from "../lib/exposure";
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

  return (
    <section className="arrival-planner" aria-label="Arrival deadline planner">
      <div className="arrival-planner-control">
        <label htmlFor="arrival-deadline">Arrive by <span>IST</span></label>
        <select id="arrival-deadline" value={deadline} onChange={(event) => setDeadline(event.target.value)}>
          {plans.map((item) => (
            <option key={item.arrival_deadline_utc} value={item.arrival_deadline_utc}>
              {localTimeLabel(item.arrival_deadline_utc, firstDeparture)}
            </option>
          ))}
        </select>
      </div>
      <div className="arrival-planner-result" aria-live="polite">
        {usable ? (
          <>
            <p className="arrival-planner-title">Leave at {formatTimeIST(choice.departure_utc)}</p>
            <p>Estimated arrival {localTimeLabel(choice.arrival_utc, firstDeparture)} · {formatDose(choice.dose_ug)} estimated inhaled PM2.5</p>
            <p className="arrival-planner-detail">
              Lowest estimated dose among {plan.scored_feasible_count} route and departure combinations that fit your deadline.
              {score?.quality === "limited" && " Limited air-station coverage."}
              {plan.scored_feasible_count < plan.feasible_count && " Some feasible combinations have no pollution estimate."}
            </p>
            {plan.reduction_vs_latest_pct !== null && plan.latest_feasible && (
              <p className="arrival-planner-detail">
                {plan.latest_feasible.departure_utc === choice.departure_utc && plan.latest_feasible.route_id === choice.route_id
                  ? "This is also the latest scored departure that fits your deadline."
                  : plan.similar_to_latest
                  ? `Similar estimated dose to leaving at ${formatTimeIST(plan.latest_feasible.departure_utc)} on the latest scored route.`
                  : `${plan.reduction_vs_latest_pct.toFixed(1)}% lower estimated dose than the latest scored departure (${formatTimeIST(plan.latest_feasible.departure_utc)}).`}
              </p>
            )}
            <button type="button" className="button button-secondary" aria-pressed={!!selected} onClick={() => onApply(slot, choice.route_id)}>
              {selected ? "Plan selected" : "Use this plan"}
            </button>
          </>
        ) : (
          <p className="arrival-planner-detail">
            {plan.reason === "no_feasible_departure"
              ? "None of the available departures can arrive by this time. Choose a later deadline."
              : "There is no usable pollution estimate for routes that can arrive by this time."}
          </p>
        )}
      </div>
    </section>
  );
}
