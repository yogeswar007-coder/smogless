import type { AirMap } from "../api/types";
import { formatDateIST, formatTimeIST } from "../lib/format";
import type { FeatureCollection, Polygon } from "geojson";

export function airFeatures(data: AirMap, index: number): FeatureCollection<Polygon> {
  const factor = data.hours[index]?.factor;
  return { type: "FeatureCollection", features: factor == null ? [] : data.cells.flatMap((cell) => {
    if (cell.pm25_ug_m3 == null || cell.quality === "unavailable") return [];
    const [w, s, e, n] = cell.bounds;
    return [{ type: "Feature" as const, properties: { pm25: cell.pm25_ug_m3 * factor, quality: cell.quality },
      geometry: { type: "Polygon" as const, coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } }];
  }) };
}

export default function AirMapControl({ data, index, open, onOpen, onHour }: {
  data: AirMap; index: number; open: boolean; onOpen: () => void; onHour: (index: number) => void;
}) {
  const hour = data.hours[index];
  const supported = data.cells.filter((cell) => cell.pm25_ug_m3 !== null && cell.quality !== "unavailable");
  const mean = supported.length ? supported.reduce((sum, cell) => sum + cell.pm25_ug_m3!, 0) / supported.length : null;
  const values = data.hours.map((h) => h.factor === null || mean === null ? null : mean * h.factor);
  const max = Math.max(1, ...values.map((value) => value ?? 0));
  return <div className="air-map-control">
    <button type="button" className="button button-secondary" aria-expanded={open} onClick={onOpen}>{open ? "Hide air map" : "Air map"}</button>
    {open && hour && <section className="air-map-panel" aria-label="Delhi Smog Clock">
      <strong>Delhi Smog Clock</strong>
      <p>{formatDateIST(hour.time_utc)} · {formatTimeIST(hour.time_utc)} IST</p>
      <p className="air-map-value">{values[index] == null ? "Unavailable" : `${Math.round(values[index]!)} µg/m³`}</p>
      <p>Estimated mean across supported pilot cells</p>
      <div className="air-map-bars" aria-hidden="true">{values.map((value, i) => <span key={data.hours[i]!.time_utc} data-selected={i === index} style={{ height: `${value === null ? 0 : Math.max(3, 100 * value / max)}%` }} />)}</div>
      <input aria-label="Forecast hour" type="range" min={0} max={data.hours.length - 1} value={index} onChange={(event) => onHour(Number(event.target.value))} />
      <div className="air-map-scale"><span>0</span><span>100</span><span>200</span><span>300+ µg/m³</span></div>
      <p>{supported.length}/{data.cells.length} cells supported. Fainter cells have limited station coverage. Blank cells are unavailable.</p>
      <p>Modelled background PM2.5, approximately 800 m cells. Future hours use CAMS forecasts. Street-level accuracy is unverified.</p>
    </section>}
  </div>;
}
