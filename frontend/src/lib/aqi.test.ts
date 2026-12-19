import { describe, expect, it } from "vitest";
import { bandRange, pm25Band, testedOn, validationSentence } from "./aqi";

describe("pm25Band (CPCB PM2.5 breakpoints)", () => {
  it("places values on the published boundaries", () => {
    expect(pm25Band(30)?.label).toBe("Good");
    expect(pm25Band(31)?.label).toBe("Satisfactory");
    expect(pm25Band(90)?.label).toBe("Moderate");
    expect(pm25Band(120)?.label).toBe("Poor");
    expect(pm25Band(121)?.label).toBe("Very poor");
    expect(pm25Band(250)?.label).toBe("Very poor");
    expect(pm25Band(251)?.label).toBe("Severe");
  });
  it("rounds before banding, so 250.4 is still very poor", () => {
    expect(pm25Band(250.4)?.label).toBe("Very poor");
    expect(pm25Band(250.6)?.label).toBe("Severe");
  });
  it("treats zero as a real reading and null as unavailable", () => {
    expect(pm25Band(0)?.label).toBe("Good");
    expect(pm25Band(null)).toBeNull();
    expect(pm25Band(Number.NaN)).toBeNull();
  });
});

describe("bandRange", () => {
  it("names one band or the span of bands", () => {
    expect(bandRange([169, 200])).toBe("Very poor");
    expect(bandRange([169, 251, 212])).toBe("Very poor to severe");
    expect(bandRange([])).toBeNull();
  });
});

describe("M1's idw-v2 validation report", () => {
  // Shaped like backend/air/validate.py output, extra fields included; values are made up for the test.
  const report = {
    data_mode: "recorded", model_version: "idw-v2", units: "ug/m3", sources: [],
    evaluated_at_utc: "2026-12-18T16:50:00Z",
    time_range_utc: ["2026-12-17T00:30:00Z", "2026-12-17T07:30:00Z"] as [string, string],
    eligible_hour_count: 8, sample_count: 4, station_count: 2, evaluated_hour_count: 2,
    mae_ug_m3: 30, rmse_ug_m3: 40, bias_ug_m3: 5,
    baseline_mae_ug_m3: 45, baselines: { local_mean: { mae_ug_m3: 45 }, nearest_station: { mae_ug_m3: 50 } },
    rows: [
      { station_id: "a", time_utc: "2026-12-17T00:30:00Z", observed: 100, predicted: 120, quality: "adequate", local_mean_predicted: 90, nearest_predicted: 95 },
      { station_id: "b", time_utc: "2026-12-17T00:30:00Z", observed: 200, predicted: 170, quality: "limited", local_mean_predicted: 210, nearest_predicted: 230 },
    ],
    excluded_rows: [],
  };

  it("states the error in its real units, with the sample count and dates", () => {
    expect(validationSentence({ ...report, mae_ug_m3: 34.37, rmse_ug_m3: 45.86, sample_count: 244 })).toBe(
      "Across 244 station-hours from 17 Dec 2026, the estimate was off by 34.37 µg/m³ on average (RMSE 45.86 µg/m³).",
    );
  });
  it("never turns the error into a percentage", () => {
    expect(validationSentence(report)).not.toMatch(/%/);
  });
  it("names the days the stations were tested on", () => {
    expect(testedOn(report)).toBe("17 Dec 2026");
  });
  it("is null when the report can't support a number", () => {
    expect(validationSentence({ ...report, mae_ug_m3: null })).toBeNull();
    expect(validationSentence({ ...report, sample_count: 0 })).toBeNull();
    expect(testedOn({ ...report, time_range_utc: null })).toBeNull();
  });
});
