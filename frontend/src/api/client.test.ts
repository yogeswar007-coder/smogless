import { afterEach, describe, expect, it, vi } from "vitest";
import { BUNDLED_DEMO_LINK } from "../lib/tripLink";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("bundled demo with a configured but unavailable API", () => {
  it("loads labelled synthetic context and comparison without a backend request", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "https://unavailable.example");
    vi.stubGlobal("window", { location: { search: BUNDLED_DEMO_LINK } });
    const fetch = vi.fn().mockRejectedValue(new Error("API unavailable"));
    vi.stubGlobal("fetch", fetch);
    const client = await import("./client");
    const context = await client.getContext({ data_mode: "synthetic" });
    const result = await client.compare({
      start: [77.2295, 28.6129], end: [77.2197, 28.5918], mode: "run",
      date_local: "2026-12-18", data_mode: "synthetic", include_arrival_plans: true,
    });
    expect(client.usingFixtures).toBe(true);
    expect(context.data_mode).toBe("synthetic");
    expect(result.data_mode).toBe("synthetic");
    expect(result.arrival_plans?.some((plan) => plan.recommended)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("loads the bundled 5 km India Gate loop fixture and rejects unsupported loops", async () => {
    vi.stubEnv("VITE_API_BASE_URL", "");
    vi.stubGlobal("window", { location: { search: "" } });
    const client = await import("./client");
    const loop = await client.compare({
      start: [77.2295, 28.6129],
      trip_type: "loop",
      target_distance_m: 5000,
      mode: "run",
      date_local: "2026-12-18",
      data_mode: "synthetic",
      include_arrival_plans: true,
    });
    expect(loop.trip_type).toBe("loop");
    expect(loop.target_distance_m).toBe(5000);
    expect(loop.routes.length).toBe(3);
    expect(loop.options.length).toBe(8);
    expect(loop.optimized_departure?.recommended).toBeTruthy();
    for (const route of loop.routes) {
      const coords = route.geometry.coordinates;
      expect(coords[0]).toEqual(coords[coords.length - 1]);
    }
    const loop3k = await client.compare({
      start: [77.2295, 28.6129],
      trip_type: "loop",
      target_distance_m: 3000,
      loop_seed: 105,
      mode: "run",
      date_local: "2026-12-18",
      data_mode: "synthetic",
    });
    expect(loop3k.target_distance_m).toBe(3000);
    expect(loop3k.loop_seed).toBe(105);
    expect(loop3k.optimized_departure?.recommended).toBeTruthy();
    await expect(
      client.compare({
        start: [77.2295, 28.6129],
        trip_type: "loop",
        target_distance_m: 2000,
        mode: "run",
        date_local: "2026-12-18",
        data_mode: "synthetic",
      }),
    ).rejects.toMatchObject({ kind: "unsupported" });
  });
});
