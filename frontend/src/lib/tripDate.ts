/**
 * Which morning to compare, and how to name it.
 *
 * The API scores eight departures from 06:00 to 09:30 IST on `date_local`.
 * In live mode, estimates only exist from the latest reading (`anchor_utc`)
 * onwards, and only while the air forecast lasts (`coverage_utc`). Asking for
 * the anchor's own date after 06:00 IST asks for a morning that has already
 * passed: at a 16:00 IST anchor, M1 measured 0 of 24 estimates for that day
 * and 24 of 24 for the next. So live mode picks the first morning that is
 * wholly ahead of the anchor and inside the forecast.
 */
import type { DataMode } from "../api/types";
import { formatTimeIST, isoDateIST } from "./format";

const FIRST_DEPARTURE_UTC = { h: 0, m: 30 }; // 06:00 IST
const WINDOW_MIN = 210; // 06:00 to 09:30
/** Room after the last departure for the longest trip (10 km on foot is about 2 h). */
const ARRIVAL_MARGIN_MIN = 120;
const DAY_MS = 86_400_000;

export interface TripDateInput {
  data_mode: DataMode;
  anchor_utc: string;
  coverage_utc: [string, string] | null;
  replay: { date_local: string } | null;
}

export type TripDate = { date: string } | { problem: string };

/** 06:00 IST on a YYYY-MM-DD date, as a UTC instant. */
function firstDeparture(dateLocal: string): number {
  const [y, mo, d] = dateLocal.split("-").map(Number);
  return Date.UTC(y!, mo! - 1, d!, FIRST_DEPARTURE_UTC.h, FIRST_DEPARTURE_UTC.m);
}

export function pickTripDate(ctx: TripDateInput): TripDate {
  if (ctx.data_mode === "recorded") return { date: ctx.replay?.date_local ?? isoDateIST(ctx.anchor_utc) };
  if (ctx.data_mode === "synthetic") return { date: isoDateIST(ctx.anchor_utc) };

  const anchor = Date.parse(ctx.anchor_utc);
  const [from, to] = ctx.coverage_utc ? ctx.coverage_utc.map(Date.parse) : [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
  for (let k = 0; k <= 2; k++) {
    const date = isoDateIST(new Date(anchor + k * DAY_MS).toISOString());
    const first = firstDeparture(date);
    if (first < anchor || first < from!) continue; // already passed, or before the forecast starts
    if (first + (WINDOW_MIN + ARRIVAL_MARGIN_MIN) * 60_000 > to!) break; // the forecast doesn't reach this morning
    return { date };
  }
  return { problem: "The air forecast doesn't reach the next morning yet." };
}

/** "today", "tomorrow", or "Fri 18 Dec", for the morning a comparison is for. */
export function morningLabel(departureUtc: string, now: Date = new Date()): string {
  const day = isoDateIST(departureUtc);
  if (day === isoDateIST(now.toISOString())) return "today";
  if (day === isoDateIST(new Date(now.getTime() + DAY_MS).toISOString())) return "tomorrow";
  return new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" }).format(
    new Date(departureUtc),
  );
}

// ---------------------------------------------------------------------------
// Live start times: "Leaving [Tomorrow] from [06:00]"
// ---------------------------------------------------------------------------

const HALF_HOUR_MS = 30 * 60_000;

export interface WindowDay {
  /** YYYY-MM-DD in IST */
  date: string;
  /** "Today", "Tomorrow" or "Mon, 22 Dec" */
  label: string;
  /** "06:00", "06:30"… in IST */
  times: string[];
}

/** "Today", "Tomorrow" or "Mon, 22 Dec" for a YYYY-MM-DD date in IST. */
export function dayLabel(dateLocal: string, now: Date = new Date()): string {
  const noonIst = `${dateLocal}T06:30:00Z`;
  const label = morningLabel(noonIst, now);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/**
 * The days and half-hour start times a live comparison can begin at: from the
 * first half hour at or after `earliest` up to `latest` (both UTC ms). IST is
 * UTC+5:30, so UTC half hours are IST half hours too. With no forecast end
 * known, two days ahead.
 */
export function windowChoices(earliest: number, latest: number | null, now: Date = new Date()): WindowDay[] {
  const last = latest ?? earliest + 2 * DAY_MS;
  const days: WindowDay[] = [];
  for (let t = Math.ceil(earliest / HALF_HOUR_MS) * HALF_HOUR_MS; t <= last; t += HALF_HOUR_MS) {
    const iso = new Date(t).toISOString();
    const date = isoDateIST(iso);
    let day = days[days.length - 1];
    if (!day || day.date !== date) {
      day = { date, label: dayLabel(date, now), times: [] };
      days.push(day);
    }
    day.times.push(formatTimeIST(iso));
  }
  return days;
}

/** The first half hour at or after a UTC instant, for a default start time. */
export function nextHalfHour(ms: number): number {
  return Math.ceil(ms / HALF_HOUR_MS) * HALF_HOUR_MS;
}

// ---------------------------------------------------------------------------
// School walks
// ---------------------------------------------------------------------------

/** When school can start, every 15 minutes: the arrival plans cover each of these. */
export const SCHOOL_TIMES = ["07:30", "07:45", "08:00", "08:15", "08:30"];

/** Earliest morning departure offered for a school run (IST "HH:MM"). */
export const SCHOOL_EARLIEST_TIME = "05:00";

/** School walks compare start times from 06:30, so the start of school (07:30 to 08:30) falls well inside the window. */
export const SCHOOL_FIRST_DEPARTURE = "06:30";

/** UTC timestamp (ms) of the school bell (IST "HH:MM") on the same IST date as `referenceUtc`. */
export function schoolDeadlineUtc(referenceUtc: string, schoolStart: string): number {
  return Date.parse(`${isoDateIST(referenceUtc)}T${schoolStart}:00+05:30`);
}

/**
 * The "YYYY-MM-DDTHH:MM" to start a school walk's comparison: 06:30 IST on the
 * preferred day if the forecast allows it, else the first morning that does.
 * Null if no 06:30 start is available.
 */
export function schoolWindowStart(earliest: number, latest: number | null, preferDate: string, now: Date = new Date()): string | null {
  const mornings = windowChoices(earliest, latest, now).filter((d) => d.times.includes(SCHOOL_FIRST_DEPARTURE));
  const day = mornings.find((d) => d.date === preferDate) ?? mornings[0];
  return day ? `${day.date}T${SCHOOL_FIRST_DEPARTURE}` : null;
}
