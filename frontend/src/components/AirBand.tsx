/**
 * "Very poor" with a small swatch in the AQI band colour. Used wherever a
 * PM2.5 level is shown to people, so they read it in familiar terms.
 * The colour never carries meaning alone: the band name is always written.
 */
import { pm25Band } from "../lib/aqi";

export default function AirBand({ pm25, showValue = true }: { pm25: number | null; showValue?: boolean }) {
  const band = pm25Band(pm25);
  if (!band || pm25 === null) return <span className="air-band">Not available</span>;
  return (
    <span className="air-band">
      <span className="air-band-swatch" style={{ background: band.color }} aria-hidden="true" />
      {band.label}
      {showValue && <span className="air-band-value"> {Math.round(pm25)} µg/m³</span>}
    </span>
  );
}
