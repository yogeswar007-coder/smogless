/**
 * "Rather exercise indoors today?": when even the cleanest route is Poor air
 * or worse, real gyms and indoor sports places near the start, from Amazon
 * Location Service. Each row shows the place on the map. Indoor air isn't
 * measured, and the section says so rather than implying it's cleaner.
 */
import "./IndoorPlaces.css";
import type { IndoorPlace, LonLat } from "../api/types";
import type { Band } from "../lib/aqi";
import { formatDistance } from "../lib/format";
import { haversineM } from "../lib/geo";
import { placeLabel } from "../lib/places";

export type IndoorState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; places: IndoorPlace[] };

interface IndoorPlacesProps {
  state: IndoorState;
  start: LonLat;
  /** The air on the cleanest route, already known to be Poor or worse. */
  band: Band;
  focusedId: string | null;
  onFocus: (id: string | null) => void;
}

const SHOWN = 5;

/** Nearest first, measured from the person's actual start, not the rounded search point. */
export function nearestIndoor(places: IndoorPlace[], start: LonLat, limit = SHOWN): (IndoorPlace & { distanceM: number })[] {
  return places
    .map((p) => ({ ...p, distanceM: haversineM(start, p.coord) }))
    .sort((a, b) => a.distanceM - b.distanceM)
    .slice(0, limit);
}

function directionsUrl([lon, lat]: LonLat): string {
  const q = new URLSearchParams({ api: "1", destination: `${lat.toFixed(5)},${lon.toFixed(5)}`, travelmode: "walking" });
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}

export default function IndoorPlaces({ state, start, band, focusedId, onFocus }: IndoorPlacesProps) {
  const places = state.status === "ready" ? nearestIndoor(state.places, start) : [];

  return (
    <section className="indoor" aria-labelledby="indoor-title">
      <h3 id="indoor-title" className="section-title indoor-title">
        Rather exercise indoors today?
      </h3>
      <p className="indoor-lede">
        <span className="indoor-swatch" style={{ background: band.color }} aria-hidden="true" />
        Every route is {band.label.toLowerCase()} air at this time.
        {places.length > 0 && " These indoor places are near your start."}
      </p>

      {state.status === "loading" && <p className="indoor-status">Looking for gyms and indoor sports near your start…</p>}
      {state.status === "error" && <p className="indoor-status">Indoor places can't be loaded right now.</p>}
      {state.status === "ready" && places.length === 0 && (
        <p className="indoor-status">We didn't find gyms or indoor sports places within 3 km of your start.</p>
      )}

      {places.length > 0 && (
        <ul className="indoor-list">
          {places.map((p) => {
            const { title } = placeLabel(p);
            return (
              <li key={p.id} className="indoor-item" data-focused={p.id === focusedId || undefined}>
                <button
                  type="button"
                  className="indoor-place"
                  aria-pressed={p.id === focusedId}
                  onClick={() => onFocus(p.id === focusedId ? null : p.id)}
                >
                  <span className="indoor-name">{title}</span>
                  <span className="indoor-detail">
                    {p.kind}, {formatDistance(p.distanceM)} away
                  </span>
                </button>
                <a className="indoor-directions" href={directionsUrl(p.coord)} target="_blank" rel="noreferrer" aria-label={`Directions to ${title}`}>
                  Directions
                </a>
              </li>
            );
          })}
        </ul>
      )}

      <p className="indoor-note">
        Indoor air isn't measured, so it may be better or worse than outside. Check opening hours before you go.
      </p>
      <p className="indoor-credit">Places from Amazon Location Service</p>
    </section>
  );
}
