/**
 * "How accurate was our forecast?": M1's check of a saved forecast against
 * the station readings that came in later, next to the simplest guess
 * (the air stays as it was). Said plainly, including when the forecast
 * did worse than that guess.
 */
import type { ForecastScorecard as Scorecard } from "../api/types";
import { formatDateIST, formatTimeIST } from "../lib/format";

const one = (value: number) => value.toFixed(1);

/** "better than", "about the same as", "slightly worse than" or "worse than" the no-change guess. */
export function versusNoChange(forecast: number, noChange: number): string {
  const ratio = forecast / noChange;
  if (ratio < 0.95) return "better than";
  if (ratio <= 1.0) return "about the same as";
  if (ratio <= 1.15) return "slightly worse than";
  return "worse than";
}

export default function ForecastScorecard({ report }: { report: Scorecard }) {
  const day = formatDateIST(report.time_range_utc[0]);
  const bias = report.bias_ug_m3 ?? null;
  const leaning =
    bias !== null && Math.abs(bias) >= report.mae_ug_m3 / 2
      ? bias > 0
        ? " It mostly predicted more smog than there was."
        : " It mostly predicted less smog than there was."
      : "";
  return (
    <details className="forecast-scorecard">
      <summary>How accurate was our forecast on {day}?</summary>
      <div className="scorecard-body">
        <p className="scorecard-answer">
          Off by <strong>{one(report.mae_ug_m3)} µg/m³</strong> on average,{" "}
          {versusNoChange(report.mae_ug_m3, report.persistence.mae_ug_m3)} assuming the air wouldn't change (
          {one(report.persistence.mae_ug_m3)} µg/m³).{leaning}
        </p>
        <p className="scorecard-meta">
          Checked against {report.sample_count} hourly readings from {report.station_count} air stations,{" "}
          {formatTimeIST(report.time_range_utc[0])} to {formatTimeIST(report.time_range_utc[1])} IST
          {report.sample_count < report.eligible_count && ` (${report.eligible_count} were possible)`}. The forecast was saved
          at {formatTimeIST(report.forecast_captured_at_utc)} IST on {formatDateIST(report.forecast_captured_at_utc)}, before
          those hours.
        </p>
        <table className="scorecard-table">
          <thead>
            <tr>
              <th scope="col">Hour (IST)</th>
              <th scope="col">Our forecast off by</th>
              <th scope="col">"No change" off by</th>
            </tr>
          </thead>
          <tbody>
            {report.hours.map((hour) => (
              <tr key={hour.time_utc}>
                <th scope="row">{formatTimeIST(hour.time_utc)}</th>
                <td>{hour.mae_ug_m3 === null ? "No data" : one(hour.mae_ug_m3)}</td>
                <td>{hour.persistence.mae_ug_m3 === null ? "No data" : one(hour.persistence.mae_ug_m3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="scorecard-meta">
          Errors are average differences in µg/m³ at the stations. This checks how the air changes hour to hour; it doesn't
          yet tell us how accurate street-level estimates are.
        </p>
      </div>
    </details>
  );
}
