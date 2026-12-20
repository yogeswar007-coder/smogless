import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import ForecastScorecard, { versusNoChange } from "./ForecastScorecard";
import report from "../../../backend/fixtures/validation/forecast_scorecard_v1.json";
import type { ForecastScorecard as Scorecard } from "../api/types";

it("shows the actual scorecard and the stronger persistence baseline", () => {
  const html = renderToStaticMarkup(<ForecastScorecard report={report as unknown as Scorecard} />);
  expect(html).toContain("80 hourly readings from 16 air stations");
  expect(html).toContain("64.8 µg/m³");
  expect(html).toContain("60.1 µg/m³");
  expect(html).toContain("yet tell us how accurate street-level estimates are");
});

it("says plainly when the forecast did worse than assuming no change", () => {
  const html = renderToStaticMarkup(<ForecastScorecard report={report as unknown as Scorecard} />);
  expect(html).toContain("slightly worse than");
  expect(html).toContain("It mostly predicted more smog than there was.");
  expect(versusNoChange(50, 60)).toBe("better than");
  expect(versusNoChange(80, 60)).toBe("worse than");
});
