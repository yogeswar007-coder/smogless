import { describe, expect, it } from "vitest";
import type { CompareResponse } from "../api/types";
import { companionChoices } from "./RunningCompanion";

describe("running companion", () => {
  it("selects valid doses and compares the next departure on the same route", () => {
    const data = { routes: [{ route_id: "a", duration_s: 600 }, { route_id: "b", duration_s: 900 }], options: [
      { scores: [{ route_id: "a", dose_ug: 100, quality: "limited" }, { route_id: "b", dose_ug: null, quality: "unavailable" }] },
      { scores: [{ route_id: "a", dose_ug: 80, quality: "limited" }, { route_id: "b", dose_ug: 70, quality: "adequate" }] },
    ] } as unknown as CompareResponse;
    const choices = companionChoices(data, 0, "a");
    expect(choices.current?.score.dose_ug).toBe(100);
    expect(choices.later?.score.dose_ug).toBe(80);
    expect(choices.best?.score.route_id).toBe("b");
    expect(companionChoices(data, 0, "b").current).toBeNull();
  });
});
