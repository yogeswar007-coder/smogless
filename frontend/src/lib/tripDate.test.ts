import { describe, expect, it } from "vitest";
import { dayLabel, morningLabel, nextHalfHour, pickTripDate, schoolWindowStart, windowChoices } from "./tripDate";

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

describe("live start times", () => {
  const now = new Date("2026-12-20T08:40:00Z"); // 14:10 IST, Sun 20 Dec
  it("offers half hours from the next one until the forecast ends, grouped by IST day", () => {
    const earliest = Date.parse("2026-12-20T08:37:00Z"); // 14:07 IST
    const latest = Date.parse("2026-12-21T04:30:00Z"); // 10:00 IST next day
    const days = windowChoices(earliest, latest, now);
    expect(days.map((d) => d.label)).toEqual(["Today", "Tomorrow"]);
    expect(days[0]!.times[0]).toBe("14:30");
    expect(days[0]!.times.at(-1)).toBe("23:30");
    expect(days[1]!.times[0]).toBe("00:00");
    expect(days[1]!.times.at(-1)).toBe("10:00");
  });
  it("names later days by weekday and rounds up to the next half hour", () => {
    expect(dayLabel("2026-12-22", now)).toBe("Tue, 22 Dec");
    expect(new Date(nextHalfHour(Date.parse("2026-12-20T08:37:00Z"))).toISOString()).toBe("2026-12-20T09:00:00.000Z");
    expect(nextHalfHour(Date.parse("2026-12-20T09:00:00Z"))).toBe(Date.parse("2026-12-20T09:00:00Z"));
  });
});

describe("schoolWindowStart", () => {
  const now = new Date("2026-12-20T08:00:00Z"); // 13:30 IST
  const earliest = Date.parse("2026-12-20T08:45:00Z");
  const latest = Date.parse("2026-12-22T04:30:00Z"); // 10:00 IST on the 22nd
  it("starts at 06:30 on the chosen day when the forecast covers it", () => {
    expect(schoolWindowStart(earliest, latest, "2026-12-22", now)).toBe("2026-12-22T06:30");
  });
  it("moves to the first morning ahead when the chosen day's 06:30 has passed", () => {
    expect(schoolWindowStart(earliest, latest, "2026-12-20", now)).toBe("2026-12-21T06:30");
  });
  it("gives null when no 06:30 start is inside the forecast", () => {
    expect(schoolWindowStart(earliest, Date.parse("2026-12-20T20:00:00Z"), "2026-12-20", now)).toBeNull();
  });
});
