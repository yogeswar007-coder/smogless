/**
 * "Rather exercise indoors today?": when even the cleanest route is Poor air
 * or worse, real gyms and indoor sports places near the start, from Amazon
 * Location Service. Picking one (here or its map pin) draws the path from the
 * start in blue and shows what getting there means: distance, time, the air
 * on the way and the PM2.5 breathed in, for the departure chosen on the time
 * strip. Several can be compared. Indoor air isn't measured, and the section
 * says so rather than implying it's cleaner.
 */
import "./IndoorPlaces.css";
import type { ApiErrorKind } from "../api/client";
import type { CompareResponse, IndoorPlace, LonLat, Mode } from "../api/types";
import { pm25Band, type Band } from "../lib/aqi";
import { formatMinutes } from "../lib/compare";
import { formatDose } from "../lib/exposure";
import { formatDistance } from "../lib/format";
import { haversineM } from "../lib/geo";
import { indoorTripSummary } from "../lib/indoorTrip";
import { placeLabel } from "../lib/places";

export type IndoorState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; places: IndoorPlace[] };

/** The path from the start to one place, fetched when it's picked. */
export type IndoorTrip =
  | { status: "loading" }
  | { status: "error"; kind: ApiErrorKind }
  | { status: "ready"; data: CompareResponse };

interface IndoorPlacesProps {
  state: IndoorState;
  start: LonLat;
  /** The air on the cleanest route, already known to be Poor or worse. */
  band: Band;
  selectedIds: string[];
  trips: Record<string, IndoorTrip>;
  /** The departure picked on the time strip. */
  slot: number;
  mode: Mode;
  onToggle: (id: string) => void;
}

const SHOWN = 5;
const MODE_WORD: Record<Mode, string> = { walk: "walk", run: "run", cycle: "ride" };

/** Nearest first, measured from the person's actual start, not the rounded search point. */
export function nearestIndoor(places: IndoorPlace[], start: LonLat, limit = SHOWN): (IndoorPlace & { distanceM: number })[] {
  return places
    .map((p) => ({ ...p, distanceM: haversineM(start, p.coord) }))
    .sort((a, b) => a.distanceM - b.distanceM)
    .slice(0, limit);
}

function googleMapsUrl(start: LonLat, [lon, lat]: LonLat, mode: Mode): string {
  const q = new URLSearchParams({
    api: "1",
    origin: `${start[1].toFixed(5)},${start[0].toFixed(5)}`,
    destination: `${lat.toFixed(5)},${lon.toFixed(5)}`,
    travelmode: mode === "cycle" ? "bicycling" : "walking",
  });
  return `https://www.google.com/maps/dir/?${q.toString()}`;
}

/** What getting to one place means, at the chosen departure. */
function TripDetails({ trip, slot, mode, start, place }: { trip: IndoorTrip | undefined; slot: number; mode: Mode; start: LonLat; place: IndoorPlace }) {
  if (!trip || trip.status === "loading") return <p className="indoor-trip-status">Finding the path and checking the air on it…</p>;
  if (trip.status === "error") {
    return (
      <p className="indoor-trip-status">
        {trip.kind === "no_routes" ? "We couldn't find a path there." : "The path couldn't be loaded. Tap the place to try again."}
      </p>
    );
  }
  const s = indoorTripSummary(trip.data, slot);
  if (!s) return <p className="indoor-trip-status">We couldn't find a path there.</p>;
  const band = pm25Band(s.meanPm25);
  return (
    <div className="indoor-trip">
      <dl className="indoor-trip-facts">
        <div>
          <dt>Getting there</dt>
          <dd>
            {formatDistance(s.distanceM)}, {formatMinutes(s.durationS)} {MODE_WORD[mode]}
          </dd>
        </div>
        <div>
          <dt>Air on the way</dt>
          <dd>
            {band ? (
              <>
                <span className="indoor-swatch" style={{ background: band.color }} aria-hidden="true" />
                {band.label}
              </>
            ) : (
              "No estimate"
            )}
          </dd>
        </div>
        <div>
          <dt>You'd breathe in</dt>
          <dd>{s.doseUg !== null ? `${formatDose(s.doseUg)} of PM2.5` : "No estimate"}</dd>
        </div>
      </dl>
      <a className="indoor-gmaps" href={googleMapsUrl(start, place.coord, mode)} target="_blank" rel="noreferrer">
        Directions in Google Maps
      </a>
    </div>
  );
}

export default function IndoorPlaces({ state, start, band, selectedIds, trips, slot, mode, onToggle }: IndoorPlacesProps) {
  const places = state.status === "ready" ? nearestIndoor(state.places, start) : [];

  return (
    <section className="indoor" aria-labelledby="indoor-title">
      <h3 id="indoor-title" className="section-title indoor-title">
        Rather exercise indoors today?
      </h3>
      <p className="indoor-lede">
        <span className="indoor-swatch" style={{ background: band.color }} aria-hidden="true" />
        Every route is {band.label.toLowerCase()} air at this time.
        {places.length > 0 && " These indoor places are near your start. Pick one or more to see the way there."}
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
            const selected = selectedIds.includes(p.id);
            return (
              <li key={p.id} className="indoor-item" data-selected={selected || undefined}>
                <button type="button" className="indoor-place" aria-expanded={selected} onClick={() => onToggle(p.id)}>
                  <span className="indoor-place-text">
                    <span className="indoor-name">{title}</span>
                    <span className="indoor-detail">
                      {p.kind}, {formatDistance(p.distanceM)} away
                    </span>
                  </span>
                  <span className="indoor-action">{selected ? "Hide path" : "Show path"}</span>
                </button>
                {selected && <TripDetails trip={trips[p.id]} slot={slot} mode={mode} start={start} place={p} />}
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
