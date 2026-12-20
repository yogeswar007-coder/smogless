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

  it("school walk: opens on the start of school and speaks of school", () => {
    const data = normal as unknown as CompareResponse;
    const html = renderToStaticMarkup(
      <ArrivalPlanner data={data} selectedSlot={0} selectedRouteId={null} onApply={() => {}} schoolStart="07:45" />,
    );
    expect(html).toContain("<details class=\"arrive-by\" open=\"\"");
    expect(html).toContain("School starts at");
    expect(html).toMatch(/<option value="[^"]*T02:15:00Z" selected="">07:45<\/option>/);
    expect(html).toContain("before school starts at 07:45.");
    expect(html).toContain("gets you to school by 07:45");
  });

  it("an ordinary trip stays folded away", () => {
    const html = renderToStaticMarkup(<ArrivalPlanner data={normal as unknown as CompareResponse} selectedSlot={0} selectedRouteId={null} onApply={() => {}} />);
    expect(html).not.toContain("open=");
    expect(html).toContain("Arrive by");
  });

  it("explains missing estimates and offers no apply action", () => {
    const html = renderToStaticMarkup(<ArrivalPlanner data={missing as unknown as CompareResponse} selectedSlot={0} selectedRouteId={null} onApply={() => {}} />);
    expect(html).toContain("no usable pollution estimate");
    expect(html).not.toContain("Use this plan");
  });
});
