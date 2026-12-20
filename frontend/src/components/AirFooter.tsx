/**
 * The bottom of the panel: how bad the air is today in one line, the demo
 * notice when it applies, and a "How we estimate" link that opens a short
 * dialog with the method, how accurate it is, the data's own notes and the
 * sources. The data's notes (e.g. "CAMS global is a regional model") are
 * true but technical, so they live in the dialog, not in the panel.
 *
 * Every number comes from the context or compare payload; a sentence whose
 * number is missing is left out, never filled in.
 */
import "./AirFooter.css";
import { useRef } from "react";
import type { CompareResponse, ContextResponse } from "../api/types";
import { formatDateIST, formatTimeIST } from "../lib/format";
import AirBand from "./AirBand";
import { validationSentence } from "../lib/aqi";
import { runPaceNote } from "../lib/compare";
import { RESTING_L_MIN, WHO_DAILY_PM25 } from "../lib/exposure";
import { usingFixtures } from "../api/client";
import { BUNDLED_DEMO_LINK, isBundledDemo } from "../lib/tripLink";
import ForecastScorecard from "./ForecastScorecard";

interface AirFooterProps {
  context: ContextResponse;
  results: CompareResponse | null;
}

/** The middle station reading: what most of the zone is breathing. */
export function medianReading(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function partOfDay(utc: string): string {
  const d = new Date(utc);
  const istHour = Math.floor(((d.getUTCHours() * 60 + d.getUTCMinutes() + 330) % 1440) / 60); // IST = UTC + 5:30
  if (istHour < 12) return "this morning";
  if (istHour < 17) return "this afternoon";
  return "this evening";
}

/** "at 06:00", "at 06:00 on 18 Dec", or "12 min ago", depending on the data. */
function when(context: ContextResponse): string {
  if (context.data_mode === "live") {
    const times = context.stations.map((s) => Date.parse(s.observed_at_utc)).filter(Number.isFinite);
    const minutes = times.length ? Math.round((Date.now() - Math.max(...times)) / 60_000) : -1;
    if (minutes >= 0 && minutes < 90) return `${minutes} min ago`;
  }
  const time = `at ${formatTimeIST(context.anchor_utc)}`;
  return context.data_mode === "recorded" ? `${time} on ${formatDateIST(context.anchor_utc)}` : time;
}

export default function AirFooter({ context, results }: AirFooterProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const readings = context.stations.map((s) => s.pm25_ug_m3).filter((v): v is number => v !== null);
  const typical = medianReading(readings);
  const synthetic = context.data_mode === "synthetic";
  const tested = context.validation ? validationSentence(context.validation) : null;

  // Each caveat once. The synthetic one is said in our words, here and in the header badge.
  const caveats = [...new Set([...context.warnings, ...(results?.warnings ?? [])])].filter(
    (w) => !(synthetic && /synthetic/i.test(w)),
  );

  return (
    <section className="drawer-section air-footer" aria-label="Air right now">
      {typical !== null ? (
        <p className="air-footer-now">
          <span className="air-footer-band">
            <AirBand pm25={typical} showValue={false} /> air {partOfDay(context.anchor_utc)}
          </span>
          <span className="air-footer-source">
            {synthetic ? `Illustrative hourly values for ${readings.length} demo stations.` : (
              <>Hourly {readings.length === 1 ? "reading" : "readings"} from {readings.length} air{" "}
                {readings.length === 1 ? "station" : "stations"} {when(context)}.</>
            )}
          </span>
        </p>
      ) : (
        <p className="air-footer-now">No air station readings right now.</p>
      )}

      {synthetic && <p className="air-footer-caveats">Demo data: the air numbers are made up to show how it works.</p>}
      {context.data_mode === "live" && context.forecast_scorecard && <ForecastScorecard report={context.forecast_scorecard} />}

      <div className="air-footer-links">
        <button type="button" className="air-footer-link" onClick={() => dialog.current?.showModal()}>
          How we estimate
        </button>
        {/* One switch between real and sample data, worded for where you are now. */}
        {isBundledDemo(window.location.search) ? (
          <a className="air-footer-link" href="?data=live">
            Back to live air data
          </a>
        ) : (
          !usingFixtures && (
            <a className="air-footer-link" href={BUNDLED_DEMO_LINK}>
              Try it with sample data
            </a>
          )
        )}
      </div>

      <dialog
        ref={dialog}
        className="about-dialog"
        aria-labelledby="about-title"
        onClick={(e) => {
          // A click on the backdrop (the dialog element itself) closes it.
          if (e.target === e.currentTarget) dialog.current?.close();
        }}
      >
        <div className="about-dialog-body">
          <h2 id="about-title" className="about-title">
            How we estimate
          </h2>
          <p>
            We split each route into short stretches and estimate the pollution on each one from nearby air stations,
            for the time you&rsquo;d reach it. Then we add it up for how hard you&rsquo;re breathing and for how long.
            Every percentage you see compares this estimate of the PM2.5 you&rsquo;d breathe in.
          </p>
          <p>
            {tested
              ? `To test the air estimates, we hid one air station at a time and estimated its reading from the others. ${tested} This checks background PM2.5 at stations, not the air on a particular street.`
              : "We haven't tested these estimates against real stations yet."}
            {synthetic && tested && " (This test uses the demo data too.)"}
          </p>
          {context.data_mode === "live" && (
            <p>
              Morning times are a forecast: we start from the latest station readings and follow the CAMS regional air
              forecast forward, hour by hour.
            </p>
          )}
          {results?.assumptions.run_speed_km_h != null && <p>{runPaceNote(results)}</p>}
          <p>
            &ldquo;Like sitting outside&rdquo; compares the air you breathe on the move
            {results ? ` (about ${results.assumptions.breathing_rate_l_min} litres a minute)` : ""} with about{" "}
            {RESTING_L_MIN} litres a minute sitting still, in the same air. The WHO guideline is the World Health
            Organization&rsquo;s 2021 limit for PM2.5 averaged over a day, {WHO_DAILY_PM25} µg/m³.
          </p>
          <p>
            Air levels (Good to Severe) use India&rsquo;s AQI bands for PM2.5. Officially they apply to 24-hour
            averages; we apply them to hourly readings as a rough guide. This compares routes; it isn&rsquo;t medical
            advice.
          </p>
          {caveats.length > 0 && (
            <div className="about-notes">
              <h3 className="about-notes-title">Notes on this data</h3>
              <ul>
                {caveats.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="about-sources">
            Data from{" "}
            {context.sources.map((s, i) => (
              <span key={s.name}>
                {s.url ? (
                  <a href={s.url} target="_blank" rel="noreferrer">
                    {s.name}
                  </a>
                ) : (
                  s.name
                )}
                {i < context.sources.length - 2 ? ", " : i === context.sources.length - 2 ? " and " : "."}
              </span>
            ))}
            {!usingFixtures && " Place search and pin addresses from Amazon Location Service."}
          </p>
          <form method="dialog">
            <button type="submit" className="button button-primary about-close">
              Close
            </button>
          </form>
        </div>
      </dialog>
    </section>
  );
}
