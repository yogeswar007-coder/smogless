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
});
