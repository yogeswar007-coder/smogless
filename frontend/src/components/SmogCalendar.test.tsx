import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CalendarView, calendarSummary, shortDate, type Calendar } from "./SmogCalendar";

// Test data only: three mornings, one without enough stations.
const calendar: Calendar = {
  window_local: "06:00-10:00 IST",
  fetched_at_utc: "2026-12-20T05:00:00Z",
  source: "test",
  stations: [
    { station_id: "a", name: "Station A" },
    { station_id: "b", name: "Station B" },
    { station_id: "c", name: "Station C" },
  ],
  days: [
    { date: "2026-12-01", city_pm25: 245.4, station_count: 3, stations: { a: 240, b: 250, c: 246.2 } },
    { date: "2026-12-02", city_pm25: null, station_count: 2, stations: { a: 300, b: 310 } },
    { date: "2026-12-03", city_pm25: 118.6, station_count: 3, stations: { a: 110, b: 120, c: 125.8 } },
  ],
};

describe("December smog calendar", () => {
  it("finds the cleanest and worst mornings, skipping days without enough data", () => {
    const summary = calendarSummary(calendar.days)!;
    expect(summary.cleanest.date).toBe("2026-12-03");
    expect(summary.worst.date).toBe("2026-12-01");
    expect(summary.counted).toBe(2);
    expect(calendarSummary([calendar.days[1]!])).toBeNull();
  });

  it("names dates the way people say them", () => {
    expect(shortDate("2026-12-01")).toBe("Tue, 1 Dec");
  });

  it("shows each morning with its value and band, and says when there isn't enough data", () => {
    const html = renderToStaticMarkup(<CalendarView calendar={calendar} />);
    expect(html).toContain("How smoggy has December been?");
    expect(html).toContain('aria-label="Tue, 1 Dec: Very poor air (245)"');
    expect(html).toContain('aria-label="Wed, 2 Dec: not enough data"');
    expect(html).toContain("Cleanest so far: <strong>Thu, 3 Dec</strong>, Poor air (119).");
    // 1 December 2026 is a Tuesday: one blank square before it in a Monday-first week.
    expect(html.match(/<span aria-hidden="true"><\/span>/g)?.length).toBe(1);
  });
});
