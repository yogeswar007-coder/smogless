import type { ForecastScorecard as Scorecard } from "../api/types";
import { formatDateIST, formatTimeIST } from "../lib/format";

export default function ForecastScorecard({ report }: { report: Scorecard }) {
  const fmt = (value: number | null) => value === null ? "—" : value.toFixed(1);
  return (
    <details className="forecast-scorecard">
      <summary>How accurate was the forecast for {formatDateIST(report.time_range_utc[0])}?</summary>
      <p>{report.sample_count}/{report.eligible_count} measured station-hours across {report.station_count} stations on {formatDateIST(report.time_range_utc[0])}.</p>
      <p>Forecast captured {formatDateIST(report.forecast_captured_at_utc)} at {formatTimeIST(report.forecast_captured_at_utc)} IST.</p>
      <p><strong>{fmt(report.mae_ug_m3)} µg/m³</strong> forecast MAE · {fmt(report.rmse_ug_m3)} µg/m³ RMSE.</p>
      <p>Constant-concentration baseline MAE: {fmt(report.persistence.mae_ug_m3)} µg/m³.</p>
      <table>
        <thead><tr><th>Hour (IST)</th><th>Forecast MAE</th><th>Baseline MAE</th><th>Samples</th></tr></thead>
        <tbody>{report.hours.map((hour) => (
          <tr key={hour.time_utc}><td>{formatTimeIST(hour.time_utc)}</td><td>{fmt(hour.mae_ug_m3)}</td><td>{fmt(hour.persistence.mae_ug_m3)}</td><td>{hour.sample_count}</td></tr>
        ))}</tbody>
      </table>
      <p>Errors are in µg/m³ at known station locations. Forecast capture time is known; issuance time is unavailable. This checks temporal estimates, and street-level dose accuracy remains unvalidated.</p>
    </details>
  );
}
