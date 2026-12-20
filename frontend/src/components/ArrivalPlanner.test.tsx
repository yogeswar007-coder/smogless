import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CompareResponse } from "../api/types";
import ArrivalPlanner from "./ArrivalPlanner";
import normal from "../fixtures/synthetic-compare-run.json";
import missing from "../fixtures/variant-missing-scores.json";

describe("arrival deadline planner", () => {
  it("shows the scored recommendation for 08:00 IST with an apply button", () => {
    const data = normal as unknown as CompareResponse;
    const plan = data.arrival_plans!.find((item) => item.arrival_deadline_utc.endsWith("T02:30:00Z"))!;
    expect(plan.recommended).not.toBeNull();
    expect(Date.parse(plan.recommended!.arrival_utc)).toBeLessThanOrEqual(Date.parse(plan.arrival_deadline_utc));
    const html = renderToStaticMarkup(<ArrivalPlanner data={data} selectedSlot={0} selectedRouteId={null} onApply={() => {}} />);
    expect(html).toContain("Arrive by");
    expect(html).toContain("Use this plan");
    expect(html).toContain("this one means breathing the least smog");
  });

  it("explains missing estimates and offers no apply action", () => {
    const html = renderToStaticMarkup(<ArrivalPlanner data={missing as unknown as CompareResponse} selectedSlot={0} selectedRouteId={null} onApply={() => {}} />);
    expect(html).toContain("no usable pollution estimate");
    expect(html).not.toContain("Use this plan");
  });
});
