import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import TripControls from "./TripControls";
import RouteOptions from "./RouteOptions";
import RouteComparison from "./RouteComparison";
import { ApiError } from "../api/client";
import type { CompareResponse } from "../api/types";
import loopFixture from "../fixtures/synthetic-compare-loop-5km-run.json";
import { DEFAULT_MODES, LANDMARKS } from "../config/pilot";

const baseProps = {
  landmarks: LANDMARKS,
  modes: DEFAULT_MODES,
  start: { coord: LANDMARKS[0]!.coord, landmarkId: LANDMARKS[0]!.id },
  end: null,
  mode: "run" as const,
  picking: null,
  notice: null,
  comparing: false,
  showIntro: false,
  collapsed: false,
  onChangeTrip: () => {},
  when: null,
  whenLabel: null,
  demoTrip: null,
  onDemoTrip: () => {},
  onDemoLoop: () => {},
  onDemoMystery: () => {},
  onTripType: () => {},
  onTargetDistance: () => {},
  onPick: () => {},
  onLandmark: () => {},
  onPlace: () => {},
  bbox: [77.17, 28.57, 77.26, 28.66] as [number, number, number, number],
  onRemoveEndpoint: () => {},
  onLocate: () => {},
  locating: false,
  onSwap: () => {},
  onClearTrip: () => {},
  onMode: () => {},
  school: null,
  onSchool: () => {},
  onCompare: () => {},
};

describe("round-trip loop selector UI", () => {
  it("renders the loop type toggle, distance presets, and single Start & finish field", () => {
    const html = renderToStaticMarkup(<TripControls {...baseProps} tripType="loop" targetDistanceM={5000} />);
    expect(html).toContain("Round trip");
    expect(html).toContain("Start &amp; finish");
    expect(html).not.toContain(">Destination<");
    expect(html).toContain("2 km");
    expect(html).toContain("3 km");
    expect(html).toContain("5 km");
    expect(html).not.toContain(">7 km<");
    expect(html).toContain("Compare loops");
  });

  it("renders a collapsed loop card when results are shown", () => {
    const html = renderToStaticMarkup(
      <TripControls {...baseProps} tripType="loop" targetDistanceM={5000} collapsed whenLabel="Tomorrow, 06:00" />,
    );
    expect(html).toContain("5 km loop · Running");
    expect(html).toContain("India Gate");
    expect(html).toContain("Tomorrow, 06:00");
  });

  it("shows distance, duration and the air in plain AQI words on loop option cards", () => {
    const data = loopFixture as unknown as CompareResponse;
    const html = renderToStaticMarkup(
      <RouteOptions
        data={data}
        option={data.options[0]!}
        suggestedRouteId={data.options[0]!.fastest_route_id}
        selectedRouteId={data.options[0]!.fastest_route_id}
        showQuality={false}
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("Shortest, least pollution");
    expect(html).toContain("Another loop");
    // Units like µg and µg/m³ live in "What this means for you", not on the cards.
    expect(html).toMatch(/(Good|Satisfactory|Moderate|Poor|Very poor|Severe) air/);
    expect(html).not.toContain("µg");
    expect(html).toContain("km");
    expect(html).toContain("min");
  });

  it("renders Mystery Run with 3 km and 5 km options only and an optimized departure card", () => {
    const formHtml = renderToStaticMarkup(<TripControls {...baseProps} tripType="mystery" targetDistanceM={3000} />);
    expect(formHtml).toContain("Mystery run");
    expect(formHtml).toContain("3 km");
    expect(formHtml).toContain("5 km");
    expect(formHtml).not.toContain(">2 km<");
    expect(formHtml).not.toContain(">7 km<");
    expect(formHtml).not.toContain("Travel mode");
    expect(formHtml).toContain("Discover mystery run");

    const cardHtml = renderToStaticMarkup(
      <TripControls {...baseProps} tripType="mystery" targetDistanceM={5000} collapsed whenLabel="Tomorrow, 06:00" />,
    );
    expect(cardHtml).toContain("Mystery 5 km · Run");

    const data = loopFixture as unknown as CompareResponse;
    const resultHtml = renderToStaticMarkup(
      <RouteComparison
        compare={{ status: "ready", requestId: 1, data }}
        slot={7}
        selectedRouteId={data.optimized_departure!.recommended!.route_id}
        canUseDemo={false}
        canUseBundledDemo={false}
        isLoop
        isMystery
        targetDistanceM={5000}
        isFixtureData
        onShuffleMystery={() => {}}
        center={[77.22, 28.61]}
        mode="run"
        schoolStart={null}
        tripName="India Gate 5 km mystery run"
        validation={null}
        start={LANDMARKS[0]!.coord}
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
    expect(resultHtml).toContain("Mystery 5 km run");
    expect(resultHtml).toContain("Leave at 09:30 IST");
    expect(resultHtml).toContain("Shuffle another loop");
    expect(resultHtml).toContain("Sample data reuses saved India Gate loops");

    const errHtml = renderToStaticMarkup(
      <RouteComparison
        compare={{ status: "error", requestId: 2, error: new ApiError("unsupported", "Not in sample data.") }}
        slot={0}
        selectedRouteId={null}
        canUseDemo={false}
        canUseBundledDemo={false}
        isLoop
        center={[77.22, 28.61]}
        mode="run"
        schoolStart={null}
        tripName="Lodhi Garden 5 km loop"
        validation={null}
        start={LANDMARKS[1]!.coord}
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
    expect(errHtml).toContain("Change the starting point, distance or travel mode above");
    expect(errHtml).not.toContain("destination");
  });
});
