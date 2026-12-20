import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CompareResponse } from "../api/types";
import ArrivalPlanner from "./ArrivalPlanner";
import RouteComparison from "./RouteComparison";
import { companionChoices } from "./RunningCompanion";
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

  it("school walk never offers post-bell deadlines or departure times after school starts", () => {
    const data = normal as unknown as CompareResponse;
    // ArrivalPlanner dropdown must only include school bell times (07:30–08:30), never 09:00+ or 10:30.
    const plannerHtml = renderToStaticMarkup(
      <ArrivalPlanner data={data} selectedSlot={0} selectedRouteId={null} onApply={() => {}} schoolStart="08:00" layout="verdict" />,
    );
    expect(plannerHtml).toContain(">07:30</option>");
    expect(plannerHtml).toContain(">08:00</option>");
    expect(plannerHtml).toContain(">08:30</option>");
    expect(plannerHtml).not.toContain(">09:00</option>");
    expect(plannerHtml).not.toContain(">09:30</option>");
    expect(plannerHtml).not.toContain(">10:00</option>");
    expect(plannerHtml).not.toContain(">10:30</option>");

    // TimeStrip on a school walk must only show departures that arrive before 08:00.
    const comparisonHtml = renderToStaticMarkup(
      <RouteComparison
        compare={{ status: "ready", requestId: 1, data }}
        slot={0}
        selectedRouteId={data.routes[0]!.route_id}
        canUseDemo={false}
        canUseBundledDemo={false}
        isLoop={false}
        isMystery={false}
        isFixtureData={false}
        center={[77.22, 28.61]}
        mode="walk"
        schoolStart="08:00"
        tripName="India Gate to Lodhi Garden"
        validation={null}
        start={[77.2295, 28.6129]}
        indoor={null}
        selectedIndoor={[]}
        indoorTrips={{}}
        onToggleIndoor={() => {}}
        onSlot={() => {}}
        onSelectRoute={() => {}}
        onRetry={() => {}}
        onDemoTrip={() => {}}
      />,
    );
    expect(comparisonHtml).toContain("When to leave before 08:00");
    expect(comparisonHtml).toContain(">06:00</span>");
    expect(comparisonHtml).not.toContain(">08:00</span>");
    expect(comparisonHtml).not.toContain(">08:30</span>");
    expect(comparisonHtml).not.toContain(">09:00</span>");
    expect(comparisonHtml).not.toContain(">09:30</span>");

    // Running companion recommendations also respect the school bell.
    const choices = companionChoices(data, 0, data.routes[0]!.route_id, "08:00");
    expect(choices.best).not.toBeNull();
    const bestOpt = data.options[choices.best!.slot]!;
    expect(Date.parse(bestOpt.departure_utc) + choices.best!.duration * 1000).toBeLessThanOrEqual(
      Date.parse("2026-12-18T08:00:00+05:30"),
    );
  });
});
