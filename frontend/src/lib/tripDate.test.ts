import { describe, expect, it } from "vitest";
import { morningLabel, pickTripDate } from "./tripDate";

const live = (anchor: string, coverage: [string, string] | null = ["2026-12-17T00:00:00Z", "2026-12-22T23:00:00Z"]) =>
  pickTripDate({ data_mode: "live", anchor_utc: anchor, coverage_utc: coverage, replay: null });

describe("pickTripDate", () => {
  it("live, afternoon anchor: picks tomorrow, not the elapsed morning (M1's Dec 19 16:00 IST case)", () => {
    expect(live("2026-12-19T10:30:00Z")).toEqual({ date: "2026-12-20" });
  });
  it("live, before 06:00 IST: today's morning is still ahead", () => {
    expect(live("2026-12-18T23:30:00Z")).toEqual({ date: "2026-12-19" }); // 05:00 IST on the 19th
  });
  it("live, mid-morning anchor: today's window has started, so tomorrow", () => {
    expect(live("2026-12-19T01:30:00Z")).toEqual({ date: "2026-12-20" }); // 07:00 IST
  });
  it("live: says so when the forecast ends before the next morning's trips", () => {
    const result = live("2026-12-19T10:30:00Z", ["2026-12-19T00:00:00Z", "2026-12-20T03:00:00Z"]);
    expect(result).toEqual({ problem: "The air forecast doesn't reach the next morning yet." });
  });
  it("recorded: uses the replay's own date", () => {
    expect(pickTripDate({ data_mode: "recorded", anchor_utc: "2026-12-17T00:30:00Z", coverage_utc: null, replay: { date_local: "2026-12-17" } }))
      .toEqual({ date: "2026-12-17" });
  });
  it("synthetic: the demo's fixed date", () => {
    expect(pickTripDate({ data_mode: "synthetic", anchor_utc: "2026-12-18T00:30:00Z", coverage_utc: null, replay: null }))
      .toEqual({ date: "2026-12-18" });
  });
});

describe("morningLabel", () => {
  const now = new Date("2026-12-19T10:30:00Z"); // 16:00 IST, 19 Dec
  it("names today and tomorrow, and dates anything else", () => {
    expect(morningLabel("2026-12-19T00:30:00Z", now)).toBe("today");
    expect(morningLabel("2026-12-20T00:30:00Z", now)).toBe("tomorrow");
    expect(morningLabel("2026-12-18T00:30:00Z", now)).toBe("Fri, 18 Dec");
  });
});
