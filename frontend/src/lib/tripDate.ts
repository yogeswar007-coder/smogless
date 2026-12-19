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
import { isoDateIST } from "./format";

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
