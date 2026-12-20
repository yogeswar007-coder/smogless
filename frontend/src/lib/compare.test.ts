import { describe, expect, it } from "vitest";
import type { CompareResponse, DepartureOption, Route, RouteScore } from "../api/types";
import {
  cleanestMeanAt,
  bestDepartureFor,
  coverageNote,
  departureNote,
  formatMinutes,
  formatTargetKm,
  headline,
  optimizedSlotIndex,
  pickNextLoopSeed,
  recommendedRouteId,
  reductionPct,
  routeLabel,
  routeRole,
  runPaceNote,
  subline,
  summarizeSlot,
  timeComparison,
  vsFastest,
} from "./compare";

// --- tiny builders: just enough payload to exercise each rule ---------------

function route(id: string, duration_s: number): Route {
  return { route_id: id, geometry: { type: "LineString", coordinates: [[77.2, 28.6], [77.21, 28.61]] }, distance_m: duration_s, duration_s };
}

function score(id: string, dose: number | null): RouteScore {
  return {
    route_id: id,
    dose_ug: dose,
    mean_pm25_ug_m3: dose === null ? null : 100,
    nearest_station_m: 500,
    max_nearest_station_m: 900,
    quality: dose === null ? "unavailable" : "adequate",
    notes: [],
  };
}

function option(departure: string, scores: RouteScore[], fastest: string | null, lowest: string | null): DepartureOption {
  return { departure_utc: departure, scores, fastest_route_id: fastest, lowest_dose_route_id: lowest };
}

function payload(routes: Route[], options: DepartureOption[]): CompareResponse {
  return {
    request_id: "t",
    snapshot_id: "s",
    data_mode: "synthetic",
    anchor_utc: "2026-12-18T00:30:00Z",
    generated_at_utc: "2026-12-18T00:40:00Z",
    model_version: "test",
    routes,
    options,
    assumptions: { breathing_rate_l_min: 50, road_factors_version: "none" },
    warnings: [],
  };
}

const T0 = "2026-12-18T00:30:00Z"; // 06:00 IST
const T1 = "2026-12-18T01:00:00Z"; // 06:30 IST
const T2 = "2026-12-18T01:30:00Z"; // 07:00 IST

// ---------------------------------------------------------------------------

describe("reductionPct (README formula)", () => {
  it("computes 100 * (fastest - lowest) / fastest", () => {
    expect(reductionPct(score("a", 200), score("b", 150))).toBe(25);
  });
  it("is null with a zero baseline", () => {
    expect(reductionPct(score("a", 0), score("b", 0))).toBeNull();
  });
  it("is null when either dose is missing", () => {
    expect(reductionPct(score("a", null), score("b", 150))).toBeNull();
    expect(reductionPct(score("a", 200), score("b", null))).toBeNull();
  });
});

describe("routeRole", () => {
  it("labels fastest, lower and alternatives", () => {
    const opt = option(T0, [score("a", 200), score("b", 150), score("c", 210)], "a", "b");
    expect(routeRole("a", opt)).toBe("fastest");
    expect(routeRole("b", opt)).toBe("lower");
    expect(routeRole("c", opt)).toBe("alternative");
  });
  it("merges into 'both' when one route wins both", () => {
    expect(routeRole("a", option(T0, [score("a", 150)], "a", "a"))).toBe("both");
  });
  it("doesn't call a route 'Less pollution' for a tie under 2% (seen on live data)", () => {
    expect(routeRole("b", option(T0, [score("a", 200), score("b", 198)], "a", "b"))).toBe("alternative");
  });
  it("doesn't call a route 'Less pollution' when the fastest has no estimate", () => {
    expect(routeRole("b", option(T0, [score("a", null), score("b", 150)], "a", "b"))).toBe("alternative");
  });
});

describe("recommendedRouteId", () => {
  const two = (b: number | null) => summarizeSlot(payload([route("a", 1200), route("b", 1300)], [option(T0, [score("a", 200), score("b", b)], "a", "b")]), 0);
  it("suggests the less polluted route only when it's measurably less", () => {
    expect(recommendedRouteId(two(150))).toBe("b");
    expect(recommendedRouteId(two(198))).toBe("a");
  });
});

describe("summarizeSlot + headline + subline", () => {
  it("different winners: detour and percentage come from the payload", () => {
    const data = payload([route("a", 1200), route("b", 1440)], [option(T2, [score("a", 200), score("b", 170)], "a", "b")]);
    const s = summarizeSlot(data, 0);
    expect(s.kind).toBe("different");
    if (s.kind !== "different") return;
    expect(s.detourS).toBe(240);
    expect(s.reductionPct).toBeCloseTo(15);
    expect(headline(s)).toBe("Take the less polluted route");
    expect(subline(s)).toBe("Breathe 15% less pollution, 4 min longer.");
  });

  it("zero detour says same time", () => {
    const data = payload([route("a", 1200), route("b", 1200)], [option(T0, [score("a", 200), score("b", 150)], "a", "b")]);
    expect(subline(summarizeSlot(data, 0))).toBe("Breathe 25% less pollution, same time.");
  });

  it("same winner tells you to take the fastest", () => {
    const data = payload([route("a", 1200), route("b", 1440)], [option(T0, [score("a", 150), score("b", 170)], "a", "a")]);
    const s = summarizeSlot(data, 0);
    expect(s.kind).toBe("same_route");
    expect(headline(s)).toBe("Take the fastest route");
    expect(subline(s)).toBe("You'd also breathe the least pollution on it.");
  });

  it("single route never manufactures an improvement", () => {
    const data = payload([route("a", 1200)], [option(T0, [score("a", 150)], "a", "a")]);
    const s = summarizeSlot(data, 0);
    expect(s.kind).toBe("single_route");
    expect(headline(s)).toBe("One route found");
    expect(subline(s)).not.toMatch(/%/);
  });

  it("no estimates at all: no ranking", () => {
    const data = payload([route("a", 1200), route("b", 1440)], [option(T0, [score("a", null), score("b", null)], "a", null)]);
    const s = summarizeSlot(data, 0);
    expect(s.kind).toBe("no_scores");
    expect(headline(s)).toBe("We can't compare pollution here");
    expect(subline(s)).toContain("sorted by time");
  });

  it("missing fastest dose: no percentage is calculated", () => {
    const data = payload([route("a", 1200), route("b", 1440)], [option(T0, [score("a", null), score("b", 170)], "a", "b")]);
    const s = summarizeSlot(data, 0);
    expect(s.kind).toBe("different");
    if (s.kind !== "different") return;
    expect(s.reductionPct).toBeNull();
    expect(headline(s)).toBe("We can't compare pollution here");
    expect(subline(s)).not.toMatch(/%/);
  });

  it("partial coverage: only claims the routes we could check", () => {
    const data = payload(
      [route("a", 1200), route("b", 1300), route("c", 1500)],
      [option(T0, [score("a", 150), score("b", 160), score("c", null)], "a", "a")],
    );
    expect(subline(summarizeSlot(data, 0))).toBe("You'd also breathe the least pollution on it, of the routes we could check.");
    const diff = payload(
      [route("a", 1200), route("b", 1300), route("c", 1500)],
      [option(T0, [score("a", 200), score("b", 160), score("c", null)], "a", "b")],
    );
    expect(coverageNote(summarizeSlot(diff, 0))).toBe("We couldn't check the air on 1 of 3 routes.");
  });

  it("tiny differences are called the same, not a win", () => {
    const data = payload([route("a", 1200), route("b", 1260)], [option(T0, [score("a", 200), score("b", 198)], "a", "b")]);
    const s = summarizeSlot(data, 0);
    expect(headline(s)).toBe("Take the fastest route");
    expect(subline(s)).toBe("You'd breathe about the same pollution on every route.");
  });
});

describe("vsFastest (one comparison per card)", () => {
  it("says less or more, rounded, against the fastest", () => {
    expect(vsFastest(score("b", 170), score("a", 200))).toEqual({ text: "Breathe 15% less", tone: "better" });
    expect(vsFastest(score("c", 274), score("a", 200))).toEqual({ text: "Breathe 37% more", tone: "worse" });
    expect(vsFastest(score("d", 199), score("a", 200))?.text).toBe("About the same to breathe");
  });
  it("doesn't repeat 'pollution' on the card already named for it", () => {
    expect(vsFastest(score("b", 170), score("a", 200), true)?.text).toBe("Breathe 15% less than on the fastest");
  });
  it("says nothing when either estimate is missing", () => {
    expect(vsFastest(score("b", null), score("a", 200))).toBeNull();
    expect(vsFastest(score("b", 170), score("a", null))).toBeNull();
  });
});

describe("timeComparison (when-to-leave strip)", () => {
  const data = payload(
    [route("a", 1200)],
    [option(T0, [score("a", 220)], "a", "a"), option(T1, [score("a", null)], "a", null), option(T2, [score("a", 200)], "a", "a")],
  );
  it("compares every time with the picked one and finds the lowest", () => {
    const { changes, bestSlot } = timeComparison(data, "a", 0);
    expect(changes[0]).toBe(0);
    expect(changes[1]).toBeNull();
    expect(changes[2]).toBeCloseTo((100 * -20) / 220);
    expect(bestSlot).toBe(2);
  });
  it("agrees with the advice line, so the same % appears in both places", () => {
    const { changes } = timeComparison(data, "a", 0);
    const best = bestDepartureFor(data, "a", 0);
    expect(Math.round(-changes[2]!)).toBe(Math.round(best!.lowerByPct));
  });
  it("has no comparisons when the picked time has no estimate", () => {
    expect(timeComparison(data, "a", 1).changes.every((c) => c === null)).toBe(true);
  });
});

describe("bestDepartureFor", () => {
  const data = payload(
    [route("a", 1200)],
    [
      option(T0, [score("a", 200)], "a", "a"),
      option(T1, [score("a", 220)], "a", "a"),
      option(T2, [score("a", 170)], "a", "a"),
    ],
  );

  it("finds a meaningfully lower slot for the same route", () => {
    const best = bestDepartureFor(data, "a", 1);
    expect(best?.slot).toBe(2);
    expect(best?.lowerByPct).toBeCloseTo((100 * 50) / 220);
    expect(departureNote(best)).toBe("Leave at 07:00 to breathe 23% less");
  });

  it("returns null when the selected slot is already the best", () => {
    expect(bestDepartureFor(data, "a", 2)).toBeNull();
  });

  it("returns null when the current dose is missing", () => {
    const gap = payload([route("a", 1200)], [option(T0, [score("a", null)], "a", null), option(T1, [score("a", 100)], "a", "a")]);
    expect(bestDepartureFor(gap, "a", 0)).toBeNull();
  });
});

describe("formatting", () => {
  it("never shows 0 min for a real trip", () => {
    expect(formatMinutes(20)).toBe("1 min");
    expect(formatMinutes(1360)).toBe("23 min");
  });
});

describe("runPaceNote", () => {
  it("states the pace only when the payload gives one", () => {
    const data = payload([route("a", 1200)], [option(T0, [score("a", 100)], "a", "a")]);
    expect(runPaceNote({ ...data, assumptions: { ...data.assumptions, run_speed_km_h: 8 } })).toBe("Running times assume an easy 8 km/h pace.");
    expect(runPaceNote(data)).toBe("Running times assume an easy, steady pace.");
  });
});

describe("cleanestMeanAt", () => {
  it("is the lowest scored route average at that departure, or null", () => {
    const data = {
      options: [
        { scores: [{ mean_pm25_ug_m3: 199 }, { mean_pm25_ug_m3: 187 }, { mean_pm25_ug_m3: null }] },
        { scores: [{ mean_pm25_ug_m3: null }] },
      ],
    } as unknown as CompareResponse;
    expect(cleanestMeanAt(data, 0)).toBe(187);
    expect(cleanestMeanAt(data, 1)).toBeNull();
    expect(cleanestMeanAt(data, 5)).toBeNull();
  });
});

describe("loop wording helpers", () => {
  it("uses loop-specific labels, headlines, and target km formatting", () => {
    expect(formatTargetKm(5000)).toBe("5 km");
    expect(formatTargetKm(2500)).toBe("2.5 km");
    expect(routeLabel("fastest", true)).toBe("Shortest");
    expect(routeLabel("both", true)).toBe("Shortest, least pollution");
    expect(routeLabel("alternative", true)).toBe("Another loop");
    expect(vsFastest(score("b", 170), score("a", 200), true, true)?.text).toBe("Breathe 15% less than on the shortest");

    const same = summarizeSlot(payload([route("a", 2400), route("b", 2600)], [option(T0, [score("a", 300), score("b", 350)], "a", "a")]), 0);
    expect(headline(same, true)).toBe("Take the shortest loop");
    const diff = summarizeSlot(payload([route("a", 2400), route("b", 2640)], [option(T0, [score("a", 300), score("b", 250)], "a", "b")]), 0);
    expect(headline(diff, true)).toBe("Take the less polluted loop");
    expect(subline(diff, true)).toBe("Breathe 17% less pollution, 4 min longer.");
    const single = summarizeSlot(payload([route("a", 2400)], [option(T0, [score("a", 300)], "a", "a")]), 0);
    expect(headline(single, true)).toBe("One loop found");
  });

  it("picks distinct mystery loop seeds and resolves the globally optimal departure slot", () => {
    const s1 = pickNextLoopSeed(12345);
    expect(s1).toBeGreaterThanOrEqual(1);
    expect(s1).toBeLessThanOrEqual(999_999);
    expect(s1).not.toBe(12345);

    const data = payload(
      [route("a", 1800), route("b", 1900)],
      [
        option(T0, [score("a", 250), score("b", 260)], "a", "a"),
        option(T1, [score("a", null), score("b", 180)], "a", "b"),
        option(T2, [score("a", 210), score("b", 200)], "a", "b"),
      ],
    );
    expect(optimizedSlotIndex(data)).toEqual({ slot: 1, routeId: "b" });
    expect(
      optimizedSlotIndex({
        ...data,
        optimized_departure: {
          recommended: {
            route_id: "a",
            departure_utc: T2,
            arrival_utc: T2,
            distance_m: 3100,
            duration_s: 1800,
            dose_ug: 210,
            mean_pm25_ug_m3: 140,
          },
          earliest_best: null,
          reduction_vs_earliest_pct: null,
          similar_to_earliest: false,
          reason: null,
        },
      }),
    ).toEqual({ slot: 2, routeId: "a" });
  });
});
