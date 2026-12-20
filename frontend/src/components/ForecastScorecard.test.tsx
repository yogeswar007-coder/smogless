import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import ForecastScorecard from "./ForecastScorecard";
import report from "../../../backend/fixtures/validation/forecast_scorecard_v1.json";
import type { ForecastScorecard as Scorecard } from "../api/types";

it("shows the actual scorecard and the stronger persistence baseline", () => {
  const html = renderToStaticMarkup(<ForecastScorecard report={report as unknown as Scorecard} />);
  expect(html).toContain("80/80 measured station-hours");
  expect(html).toContain("64.8 µg/m³");
  expect(html).toContain("60.1 µg/m³");
  expect(html).toContain("street-level dose accuracy remains unvalidated");
});
