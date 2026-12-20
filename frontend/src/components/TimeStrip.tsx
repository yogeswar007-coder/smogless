/**
 * "When to leave": the eight departure times as one strip of buttons.
 *
 * Each time is tinted by how light it is outside (night, twilight, day),
 * so a 6 AM runner sees at a glance which times are still dark. Under each
 * time: how much more or less pollution you'd breathe than at the time you
 * picked, on the chosen route. The lowest time is marked. No axis, no units.
 *
 * Behind each time, haze rises from the ground as high as that time's smog:
 * the sky of the morning with its smog, so the cleanest time reads at a glance.
 *
 * It behaves as a radio group: one time is selected, arrow keys move it.
 */
import "./TimeStrip.css";
import { useRef, type CSSProperties, type KeyboardEvent } from "react";
import type { CompareResponse } from "../api/types";
import { formatDateIST, formatTimeIST } from "../lib/format";
import { daylightAt, sunriseBetween } from "../lib/sun";

interface TimeStripProps {
  data: CompareResponse;
  slot: number;
  /** Per slot: % change in pollution breathed vs the picked slot (negative = less); null = unknown. */
  changes: (number | null)[];
  /** The slot with the least pollution, if known. */
  bestSlot: number | null;
  /** [lon, lat] of the pilot zone, for daylight. */
  center: [number, number];
  /** "Leave at 07:30 for 9% less", or null when the selected time is already best. */
  advice: { text: string; slot: number } | null;
  /** The morning these times are on: "today", "tomorrow" or "Fri, 18 Dec". */
  morning: string;
  /** Per slot, 0–1: how high the haze reaches (this route's smog, relative across the morning); null = unknown. */
  haze?: (number | null)[];
  /** Optional subset of slot indices to show (e.g. only pre-bell departures on a school walk). */
  visibleSlots?: number[];
  /** School walk: IST "HH:MM" bell time, used in the strip heading ("When to leave before 08:00"). */
  beforeBell?: string | null;
  onSlot: (slot: number) => void;
}

/** What a cell says under its time. The picked cell says "Best" or nothing: the others are measured from it. */
function changeText(change: number | null, picked: boolean, best: boolean): string {
  if (picked) return best ? "Best" : "";
  if (change === null) return "–";
  const rounded = Math.round(change);
  if (rounded === 0) return "Same";
  return rounded < 0 ? `\u2212${-rounded}%` : `+${rounded}%`;
}

function changeLabel(change: number | null, picked: boolean, best: boolean): string {
  if (picked) return best ? "your pick, least pollution" : "your pick";
  if (change === null) return "no estimate";
  const rounded = Math.round(change);
  const what =
    rounded === 0 ? "about the same pollution" : `${Math.abs(rounded)}% ${rounded < 0 ? "less" : "more"} pollution`;
  return `${what}${best ? ", the least of any time" : ""}`;
}

/** Where sunrise falls along the strip, as a share of its width, or null. */
function sunrisePosition(times: Date[], center: [number, number]): { at: Date; share: number } | null {
  const first = times[0];
  const last = times[times.length - 1];
  if (!first || !last || times.length < 2) return null;
  const rise = sunriseBetween(first, last, center[1], center[0]);
  if (!rise) return null;
  // Cells are equal width; times are at cell centres, half a cell from each edge.
  const step = (last.getTime() - first.getTime()) / (times.length - 1);
  const index = (rise.getTime() - first.getTime()) / step;
  return { at: rise, share: (index + 0.5) / times.length };
}

export default function TimeStrip({
  data,
  slot,
  changes,
  bestSlot,
  center,
  advice,
  morning,
  haze,
  visibleSlots,
  beforeBell = null,
  onSlot,
}: TimeStripProps) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const indices = visibleSlots ?? data.options.map((_, i) => i);
  const times = indices.map((i) => new Date(data.options[i]!.departure_utc));
  const sunrise = sunrisePosition(times, center);

  function move(event: KeyboardEvent, pos: number) {
    const keys: Record<string, number> = {
      ArrowRight: pos + 1,
      ArrowDown: pos + 1,
      ArrowLeft: pos - 1,
      ArrowUp: pos - 1,
      Home: 0,
      End: indices.length - 1,
    };
    const next = keys[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const clamped = Math.min(indices.length - 1, Math.max(0, next));
    onSlot(indices[clamped]!);
    buttons.current[clamped]?.focus();
  }

  return (
    <div className="time-strip">
      <div className="time-strip-head">
        <div>
          <h3 id="time-strip-label" className="time-strip-title">
            {beforeBell
              ? `When to leave before ${beforeBell}`
              : `When to leave ${morning === "today" || morning === "tomorrow" ? morning : `on ${morning}`}`}
            {!beforeBell &&
              times.length > 0 &&
              formatDateIST(times[0]!.toISOString()) !== formatDateIST(times[times.length - 1]!.toISOString()) &&
              ` through ${formatDateIST(times[times.length - 1]!.toISOString())}`}
          </h3>
          <p className="time-strip-key">
            {haze ? "The higher the haze, the more smog you’d breathe" : "Smog you’d breathe"}, compared with leaving at{" "}
            {formatTimeIST(data.options[slot]?.departure_utc ?? "")}.
            {/* Live morning values are projected, not measured: say so next to them. */}
            {data.data_mode === "live" && ` A forecast from today’s ${formatTimeIST(data.anchor_utc)} readings.`}
          </p>
        </div>
        {advice && (
          <button type="button" className="time-strip-advice" onClick={() => onSlot(advice.slot)}>
            {advice.text}
          </button>
        )}
      </div>

      <div className="time-strip-track">
        <div
          role="radiogroup"
          aria-labelledby="time-strip-label"
          className="time-strip-cells"
          style={{ gridTemplateColumns: `repeat(${indices.length}, minmax(0, 1fr))` }}
        >
          {indices.map((i, pos) => {
            const t = times[pos]!;
            const change = changes[i] ?? null;
            const selected = i === slot;
            const best = i === bestSlot;
            const light = daylightAt(t, center[1], center[0]);
            return (
              <button
                key={t.toISOString()}
                ref={(el) => {
                  buttons.current[pos] = el;
                }}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={`${formatTimeIST(t.toISOString())}, ${changeLabel(change, selected, best)}${light === "night" ? ", still dark" : ""}`}
                tabIndex={selected || (!indices.includes(slot) && pos === 0) ? 0 : -1}
                className="time-cell"
                data-light={light}
                data-best={best || undefined}
                data-less={(!selected && change !== null && Math.round(change) < 0) || undefined}
                onClick={() => onSlot(i)}
                onKeyDown={(e) => move(e, pos)}
              >
                {haze?.[i] != null && (
                  <span
                    className="time-cell-haze"
                    style={{ "--h": haze[i]!.toFixed(3), "--i": i } as CSSProperties}
                    aria-hidden="true"
                  />
                )}
                <span className="time-cell-time">{formatTimeIST(t.toISOString())}</span>
                <span className="time-cell-delta">{changeText(change, selected, best) || "\u00a0"}</span>
              </button>
            );
          })}
        </div>

        {sunrise && (
          <div
            className="time-strip-sunrise"
            style={{ left: `${(sunrise.share * 100).toFixed(2)}%` }}
            aria-hidden="true"
          >
            <span className="time-strip-sunrise-label">Sunrise {formatTimeIST(sunrise.at.toISOString())}</span>
          </div>
        )}
      </div>
    </div>
  );
}
