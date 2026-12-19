import { describe, expect, it } from "vitest";
import { shareMessage } from "./RouteComparison";

describe("shareMessage (what a friend reads in WhatsApp)", () => {
  it("names the trip, how and when, then the answer", () => {
    expect(shareMessage("India Gate to Lodhi Garden", "run", "tomorrow", "06:00", "Take the fastest route", "You'd also breathe the least pollution on it."))
      .toBe("India Gate to Lodhi Garden, running tomorrow at 06:00: Take the fastest route. You'd also breathe the least pollution on it.");
  });
  it("dates mornings that aren't today or tomorrow", () => {
    expect(shareMessage("Khan Market to Safdarjung's Tomb", "walk", "Fri, 18 Dec", "07:30", "One route found", null))
      .toBe("Khan Market to Safdarjung's Tomb, walking on Fri, 18 Dec at 07:30: One route found.");
  });
});
