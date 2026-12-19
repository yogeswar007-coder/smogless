/**
 * "What this means for you": the route's numbers in terms a person cares
 * about (hours of sitting outside, the WHO guideline, how sure we are), a
 * small chart of the dose at each departure time, and, folded away, the
 * modelling behind it for anyone who wants to check: how the dose adds up,
 * station distances, data quality and tested accuracy.
 */
import "./ExposureDetails.css";
import type { CompareResponse, ValidationReport } from "../api/types";
import { ROLE_LABEL, routeRole } from "../lib/compare";
import { WHO_DAILY_PM25, doseFormula, doseSeries, formatDose, formatSitting, niceTicks, qualityNote, sittingMinutes, whoMultiple } from "../lib/exposure";
import { pm25Band, testedOn } from "../lib/aqi";
import { formatDistance, formatPm25, formatTimeIST } from "../lib/format";

interface ExposureDetailsProps {
  data: CompareResponse;
  slot: number;
  routeId: string;
  validation: ValidationReport | null;
  onSlot: (slot: number) => void;
}

/** Up to 2 decimals, without trailing zeros: 34.37, 11.8. */
function plain(n: number): string {
  return String(Math.round(n * 100) / 100);
}

// ---------------------------------------------------------------------------
// Chart: dose by departure time, one route
// ---------------------------------------------------------------------------

function DoseChart(props: { data: CompareResponse; routeId: string; slot: number; role: string; onSlot: (slot: number) => void }) {
  const { data, routeId, slot, role, onSlot } = props;
  const values = doseSeries(data, routeId);
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 2) return null;

  const ticks = niceTicks(Math.min(...known), Math.max(...known));
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const n = values.length;
  const x = (i: number) => ((i + 0.5) / n) * 100;
  const y = (v: number) => ((hi - v) / (hi - lo)) * 100;

  // Break the line where an estimate is missing, never bridge it.
  const runs: string[] = [];
  let run: string[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (run.length > 1) runs.push(run.join(" "));
      run = [];
    } else run.push(`${x(i)},${y(v)}`);
  });
  if (run.length > 1) runs.push(run.join(" "));

  const times = data.options.map((o) => formatTimeIST(o.departure_utc));

  return (
    <figure className="dose-chart" data-role={role}>
      <figcaption className="dose-chart-caption">PM2.5 you'd breathe in on this route, by when you leave</figcaption>
      <div className="dose-chart-frame" aria-hidden="true">
        <div className="dose-chart-plot">
          {ticks.map((t) => (
            <span key={t} className="dose-chart-grid" style={{ top: `${y(t)}%` }}>
              <span className="dose-chart-tick">{t} µg</span>
            </span>
          ))}
          <svg className="dose-chart-line" viewBox="0 0 100 100" preserveAspectRatio="none">
            {runs.map((points) => (
              <polyline key={points} points={points} vectorEffect="non-scaling-stroke" />
            ))}
          </svg>
          {/* One column per time: tapping it picks that time, like the strip above (keyboard users have the strip). */}
          {values.map((v, i) => (
            <button
              key={i}
              type="button"
              tabIndex={-1}
              className="dose-chart-column"
              data-picked={i === slot || undefined}
              style={{ left: `${(i / n) * 100}%`, width: `${100 / n}%` }}
              onClick={() => onSlot(i)}
            >
              {v !== null && (
                <span className="dose-chart-dot" style={{ top: `${y(v)}%` }}>
                  <span className="dose-chart-value">{i === slot ? formatDose(v) : `${times[i]}: ${formatDose(v)}`}</span>
                </span>
              )}
            </button>
          ))}
        </div>
        <div className="dose-chart-times">
          {times.map((t, i) => (
            <span key={t} data-picked={i === slot || undefined}>
              {i % 2 === 0 || i === slot ? t : ""}
            </span>
          ))}
        </div>
      </div>
      {/* The same numbers for screen readers. */}
      <div className="visually-hidden">
        <table>
          <caption>PM2.5 breathed in on this route at each departure time</caption>
          <thead>
            <tr>
              <th scope="col">Leave at</th>
              <th scope="col">PM2.5 breathed in</th>
            </tr>
          </thead>
          <tbody>
            {values.map((v, i) => (
              <tr key={i}>
                <th scope="row">{times[i]}</th>
                <td>{v === null ? "No estimate" : formatDose(v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ExposureDetails({ data, slot, routeId, validation, onSlot }: ExposureDetailsProps) {
  const option = data.options[slot];
  const route = data.routes.find((r) => r.route_id === routeId);
  if (!option || !route) return null;

  const score = option.scores.find((s) => s.route_id === routeId) ?? null;
  const role = routeRole(routeId, option);
  const name = data.routes.length === 1 ? "Only route" : ROLE_LABEL[role];
  const formula = doseFormula(score, route, data.assumptions.breathing_rate_l_min);
  const quality = qualityNote(score);
  const near = score?.nearest_station_m ?? null;
  const far = score?.max_nearest_station_m ?? null;
  const tested = validation && validation.mae_ug_m3 != null && validation.sample_count > 0 ? validation : null;
  const when = tested ? testedOn(tested) : null;
  const doing = formula ? `${plain(formula.litresPerMinute)} L of air a minute` : null;
  // Only name the baseline when we know what it was.
  const baseline =
    tested?.baseline_mae_ug_m3 != null && /nearest/i.test(tested.baseline_method ?? "") ? tested.baseline_mae_ug_m3 : null;

  const mean = score?.mean_pm25_ug_m3 ?? null;
  const band = pm25Band(mean);
  const times = mean !== null ? whoMultiple(mean) : null;
  const sitting = formula ? formatSitting(sittingMinutes(formula.minutes, formula.litresPerMinute)) : null;
  const sure = quality.label === "Good" ? "Good estimate." : quality.label === "Rough" ? "Rough estimate." : "No estimate.";
  const sureWhy =
    quality.label === "Good"
      ? "Air stations are close to every part of this route."
      : quality.label === "Rough"
        ? quality.text
        : "There aren't enough air stations near this route.";

  return (
    <section className="exposure" aria-labelledby="exposure-title">
      <div className="exposure-head">
        <h3 id="exposure-title" className="exposure-title">
          What this means for you
        </h3>
        <p className="exposure-for">
          {name}, leaving at {formatTimeIST(option.departure_utc)}
        </p>
      </div>

      <dl className="exposure-plain">
        {formula && sitting && (
          <div>
            <dt>Like sitting outside for</dt>
            <dd>
              <strong>About {sitting}.</strong> In {Math.round(formula.minutes)} minutes on the move you breathe as much
              air, and the smog in it, as you would sitting outside that long.
            </dd>
          </div>
        )}
        {band && mean !== null && (
          <div>
            <dt>Air on this route</dt>
            <dd>
              <span className="exposure-swatch" style={{ background: band.color }} aria-hidden="true" />
              <strong>{band.label}</strong>
              {times !== null
                ? `, about ${times}× the WHO daily guideline (${WHO_DAILY_PM25} µg/m³).`
                : `, within the WHO daily guideline (${WHO_DAILY_PM25} µg/m³).`}
            </dd>
          </div>
        )}
        <div>
          <dt>How sure we are</dt>
          <dd>
            <strong>{sure}</strong> {sureWhy}
            {tested && ` Tested against real air stations, it's usually within ${plain(tested.mae_ug_m3!)} µg/m³.`}
          </dd>
        </div>
      </dl>

      <DoseChart data={data} routeId={routeId} slot={slot} role={role} onSlot={onSlot} />

      {/* The modelling, folded away: for judges, teammates and anyone who wants to check. */}
      <details className="exposure-more">
        <summary>How we worked this out</summary>
        <dl className="exposure-facts">
          {formula && (
            <div>
              <dt>How it adds up</dt>
              <dd className="exposure-formula">
                <span>{formatPm25(formula.meanPm25)} average</span>
                <span aria-hidden="true">×</span>
                <span>{Math.round(formula.minutes)} min</span>
                <span aria-hidden="true">×</span>
                <span>{doing}</span>
                <span aria-hidden="true">≈</span>
                <strong>{formatDose(formula.dose)} breathed in</strong>
              </dd>
            </div>
          )}

          {near !== null && (
            <div>
              <dt>Nearest air station</dt>
              <dd>
                {far !== null && formatDistance(far) !== formatDistance(near)
                  ? `Every stretch is within ${formatDistance(far)} of one; the closest is ${formatDistance(near)} away.`
                  : `${formatDistance(near)} away.`}
              </dd>
            </div>
          )}

          <div>
            <dt>Data quality</dt>
            <dd>
              <span className="exposure-quality" data-quality={quality.label}>
                {quality.label}
              </span>{" "}
              {quality.text}
            </dd>
          </div>

          <div>
            <dt>Tested accuracy</dt>
            <dd>
              {tested ? (
                <>
                  <span className="exposure-scores">
                    <span>
                      <strong>{plain(tested.mae_ug_m3!)} µg/m³</strong> average error (MAE)
                    </span>
                    {tested.rmse_ug_m3 != null && (
                      <span>
                        <strong>{plain(tested.rmse_ug_m3)} µg/m³</strong> RMSE
                      </span>
                    )}
                  </span>
                  <span className="exposure-method">
                    We hid one air station at a time and estimated it from the others: {tested.sample_count} station-hours
                    {when ? `, ${when}` : ""}.
                    {baseline !== null && ` Copying the nearest station instead was off by ${plain(baseline)} µg/m³.`}
                    {data.data_mode === "synthetic" && " These are demo figures."}
                  </span>
                </>
              ) : (
                "Not tested against real stations yet."
              )}
            </dd>
          </div>
        </dl>
      </details>
    </section>
  );
}
