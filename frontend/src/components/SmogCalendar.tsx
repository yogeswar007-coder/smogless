/**
 * "December mornings": a calendar of measured morning PM2.5 across the pilot
 * area, one square per day, for anyone asking "how bad has this month been?".
 *
 * The data is a static file made by backend/smog_calendar.py from OpenAQ
 * station hours: measured readings only, nothing estimated. Without the file
 * the card doesn't appear.
 */
import "./SmogCalendar.css";
import { useEffect, useState, type CSSProperties } from "react";
import { pm25Band } from "../lib/aqi";

export interface CalendarDay {
  date: string; // YYYY-MM-DD, IST
  city_pm25: number | null; // null: fewer than 3 stations had a full enough morning
  station_count: number;
  stations: Record<string, number>;
}

export interface Calendar {
  window_local: string;
  fetched_at_utc: string;
  source: string;
  stations: { station_id: string; name: string }[];
  days: CalendarDay[];
}

const URL = `${import.meta.env.BASE_URL}smog-calendar.json`;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function isCalendar(x: unknown): x is Calendar {
  const c = x as Partial<Calendar> | null;
  return !!c && Array.isArray(c.days) && Array.isArray(c.stations) && typeof c.fetched_at_utc === "string";
}

/** "Wed 3 Dec" for a YYYY-MM-DD date. */
export function shortDate(day: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));
}

/** Cleanest and worst mornings among days with enough data; null if there are none. */
export function calendarSummary(
  days: CalendarDay[],
): { cleanest: CalendarDay; worst: CalendarDay; counted: number } | null {
  const counted = days.filter((d): d is CalendarDay & { city_pm25: number } => d.city_pm25 !== null);
  if (counted.length === 0) return null;
  const cleanest = counted.reduce((a, b) => (b.city_pm25 < a.city_pm25 ? b : a));
  const worst = counted.reduce((a, b) => (b.city_pm25 > a.city_pm25 ? b : a));
  return { cleanest, worst, counted: counted.length };
}

/** "Very poor air (245)": the AQI word first, the number for those who want it. */
function valueWithBand(pm25: number): string {
  return `${pm25Band(pm25)?.label ?? "Unknown"} air (${Math.round(pm25)})`;
}

export function CalendarView({ calendar }: { calendar: Calendar }) {
  const [picked, setPicked] = useState<string | null>(null);
  const summary = calendarSummary(calendar.days);
  const first = calendar.days[0];
  if (!first) return null;
  const blanks = (new Date(`${first.date}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
  const day = calendar.days.find((d) => d.date === picked) ?? null;
  const names = new Map(calendar.stations.map((s) => [s.station_id, s.name]));
  const fetchedAt = new Date(calendar.fetched_at_utc);
  const fetched = Number.isNaN(fetchedAt.getTime())
    ? null
    : new Intl.DateTimeFormat("en-IN", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Kolkata",
      }).format(fetchedAt);

  return (
    // A section of the "Today's air" drawer.
    <section className="drawer-section smog-calendar" aria-labelledby="smog-calendar-heading">
      <h3 id="smog-calendar-heading" className="drawer-section-title">
        How smoggy has December been?
      </h3>
      <div className="smog-calendar-body">
        <p className="smog-calendar-lede">
          How smoggy each morning was between 6 and 10 AM, measured at up to {calendar.stations.length} stations nearby.
          Tap a day for details.
        </p>
        {summary && (
          <p className="smog-calendar-summary">
            Cleanest so far: <strong>{shortDate(summary.cleanest.date)}</strong>,{" "}
            {valueWithBand(summary.cleanest.city_pm25!)}. Worst: <strong>{shortDate(summary.worst.date)}</strong>,{" "}
            {valueWithBand(summary.worst.city_pm25!)}.
          </p>
        )}

        <div className="smog-calendar-grid" role="group" aria-label="December mornings, by day">
          {WEEKDAYS.map((w) => (
            <span key={w} className="smog-calendar-weekday" aria-hidden="true">
              {w.slice(0, 1)}
            </span>
          ))}
          {Array.from({ length: blanks }, (_, i) => (
            <span key={`blank-${i}`} aria-hidden="true" />
          ))}
          {calendar.days.map((d) => {
            const band = d.city_pm25 === null ? null : pm25Band(d.city_pm25);
            const label =
              d.city_pm25 === null
                ? `${shortDate(d.date)}: not enough data`
                : `${shortDate(d.date)}: ${valueWithBand(d.city_pm25)}`;
            return (
              <button
                key={d.date}
                type="button"
                className="smog-day"
                data-empty={d.city_pm25 === null || undefined}
                aria-pressed={picked === d.date}
                aria-label={label}
                title={label}
                style={band ? ({ "--band": band.color } as CSSProperties) : undefined}
                onClick={() => setPicked(picked === d.date ? null : d.date)}
              >
                <span className="smog-day-date">{Number(d.date.slice(8))}</span>
                <span className="smog-day-value">{d.city_pm25 === null ? "–" : Math.round(d.city_pm25)}</span>
              </button>
            );
          })}
        </div>

        {day && (
          <div className="smog-calendar-detail" aria-live="polite">
            <p className="smog-calendar-detail-head">
              <strong>{shortDate(day.date)}</strong>:{" "}
              {day.city_pm25 === null
                ? `not enough data (${day.station_count} of the needed 3 stations had a full morning)`
                : `${valueWithBand(day.city_pm25)}, averaged over ${day.station_count} stations`}
            </p>
            {day.station_count > 0 && (
              <ul className="smog-calendar-stations">
                {Object.entries(day.stations)
                  .sort((a, b) => b[1] - a[1])
                  .map(([id, value]) => (
                    <li key={id}>
                      <span
                        className="smog-station-swatch"
                        style={{ background: pm25Band(value)?.color }}
                        aria-hidden="true"
                      />
                      <span className="smog-station-name">{names.get(id) ?? id}</span>
                      <span className="smog-station-value">{Math.round(value)}</span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        )}

        <p className="smog-calendar-credit">
          Numbers are morning PM2.5 in µg/m³ from fixed monitoring stations via OpenAQ. Colours are India's AQI bands
          for PM2.5, a guide for 4-hour averages.{fetched && ` Updated ${fetched} IST.`}
        </p>
      </div>
    </section>
  );
}

export default function SmogCalendar() {
  const [calendar, setCalendar] = useState<Calendar | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(URL, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: unknown) => isCalendar(data) && setCalendar(data))
      .catch(() => {}); // no calendar file yet: the card stays hidden
    return () => controller.abort();
  }, []);
  return calendar ? <CalendarView calendar={calendar} /> : null;
}
