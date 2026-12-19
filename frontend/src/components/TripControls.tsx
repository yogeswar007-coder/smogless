/**
 * Trip setup: start, destination, travel mode and the Compare action.
 *
 * Every map interaction has a keyboard equivalent here: a landmark list for
 * each endpoint and native radio buttons for the mode.
 */
import "./TripControls.css";
import type { Landmark, Mode, ModeInfo } from "../api/types";
import type { Endpoint, Which } from "../state";
import { haversineM } from "../lib/geo";

interface TripControlsProps {
  landmarks: Landmark[];
  modes: ModeInfo[];
  start: Endpoint | null;
  end: Endpoint | null;
  mode: Mode;
  picking: Which | null;
  notice: string | null;
  comparing: boolean;
  showIntro: boolean;
  /** Show a one-line summary instead of the form, so results sit above the fold. */
  collapsed: boolean;
  onExpand: () => void;
  demoTrip: { start: Landmark; end: Landmark; mode: Mode } | null;
  onDemoTrip: () => void;
  onPick: (which: Which | null) => void;
  onLandmark: (which: Which, landmarkId: string) => void;
  onRemoveEndpoint: (which: Which) => void;
  /** Set the start from the phone's location. */
  onLocate: () => void;
  locating: boolean;
  onSwap: () => void;
  onClearTrip: () => void;
  onMode: (mode: Mode) => void;
  onCompare: () => void;
}

const MODE_NAME: Record<Mode, string> = { walk: "Walk", run: "Run", cycle: "Cycle" };
const MODE_VERB: Record<Mode, string> = { walk: "walking", run: "running", cycle: "cycling" };
const MODE_GERUND: Record<Mode, string> = { walk: "Walking", run: "Running", cycle: "Cycling" };
const MAP_POINT = "__map";

function formatCoord([lon, lat]: [number, number]): string {
  return `${lat.toFixed(4)}° N, ${lon.toFixed(4)}° E`;
}

function CrosshairIcon() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <circle cx="10" cy="10" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 1.5v4M10 14.5v4M1.5 10h4M14.5 10h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function SwapIcon() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <path
        d="M6 3v13M6 16l-3-3M6 16l3-3M14 17V4M14 4l-3 3M14 4l3 3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface EndpointFieldProps {
  which: Which;
  endpoint: Endpoint | null;
  landmarks: Landmark[];
  picking: boolean;
  onPick: (which: Which | null) => void;
  onLandmark: (which: Which, landmarkId: string) => void;
  onRemove: (which: Which) => void;
}

function LocateIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <path d="M17 3L3 9.2l6 1.8 1.8 6z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
  );
}

function RemoveIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function EndpointField({ which, endpoint, landmarks, picking, onPick, onLandmark, onRemove }: EndpointFieldProps) {
  const id = `endpoint-${which}`;
  const label = which === "start" ? "Start" : "Destination";
  const value = endpoint ? (endpoint.landmarkId ?? MAP_POINT) : "";
  return (
    <div className="endpoint-field" data-which={which} data-picking={picking || undefined}>
      <span className="endpoint-glyph" aria-hidden="true" />
      <div className="endpoint-field-input">
        <label htmlFor={id} className="endpoint-field-label">
          {label}
        </label>
        <select id={id} value={value} onChange={(e) => onLandmark(which, e.target.value)}>
          <option value="">{picking ? "Click the map, or choose a place" : "Choose a place"}</option>
          {landmarks.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
          {value === MAP_POINT && endpoint && <option value={MAP_POINT}>{endpointName(endpoint, landmarks)}</option>}
        </select>
        {endpoint && endpoint.landmarkId === null && <p className="endpoint-coord">{formatCoord(endpoint.coord)}</p>}
      </div>
      {endpoint ? (
        <button
          type="button"
          className="icon-button icon-button-quiet"
          aria-label={`Remove ${label.toLowerCase()}`}
          title={`Remove ${label.toLowerCase()}`}
          onClick={() => onRemove(which)}
        >
          <RemoveIcon />
        </button>
      ) : (
        <span aria-hidden="true" />
      )}
      <button
        type="button"
        className="icon-button"
        aria-pressed={picking}
        aria-label={`Pick ${label.toLowerCase()} on the map`}
        title={`Pick ${label.toLowerCase()} on the map`}
        onClick={() => onPick(picking ? null : which)}
      >
        <CrosshairIcon />
      </button>
    </div>
  );
}

/** Within this distance of a known place, a dropped pin is called "Near <place>". */
const NEAR_M = 400;

/** A place name people recognise: the landmark, "Near <landmark>", or "Dropped pin". */
function endpointName(endpoint: Endpoint | null, landmarks: Landmark[]): string {
  if (!endpoint) return "Not set";
  const named = landmarks.find((l) => l.id === endpoint.landmarkId);
  if (named) return named.name;
  const near = landmarks
    .map((l) => ({ l, d: haversineM(l.coord, endpoint.coord) }))
    .filter(({ d }) => d <= NEAR_M)
    .sort((a, b) => a.d - b.d)[0];
  return near ? `Near ${near.l.name}` : "Dropped pin";
}

export default function TripControls(props: TripControlsProps) {
  const { landmarks, modes, start, end, mode, picking, notice, comparing, showIntro, demoTrip } = props;

  if (props.collapsed) {
    return (
      <section className="panel-section trip-compact" aria-label="Your trip">
        <div className="trip-compact-text">
          <p className="trip-compact-route">
            <span className="trip-compact-place">
              <span className="trip-compact-glyph" data-which="start" aria-hidden="true" />
              {endpointName(start, landmarks)}
            </span>
            <span className="trip-compact-to">to</span>
            <span className="trip-compact-place">
              <span className="trip-compact-glyph" data-which="end" aria-hidden="true" />
              {endpointName(end, landmarks)}
            </span>
          </p>
          <p className="trip-compact-mode">{MODE_GERUND[mode]}</p>
        </div>
        <button type="button" className="button button-secondary trip-compact-edit" onClick={props.onExpand}>
          Change trip
        </button>
      </section>
    );
  }

  const ready = !!start && !!end;
  const unavailable = modes.filter((m) => !m.available);

  return (
    <section className="panel-section trip" aria-labelledby="trip-heading">
      <h2 id="trip-heading" className="trip-heading">
        Where are you going this morning?
      </h2>
      {showIntro && (
        <p className="trip-lede">
          Cold, still mornings trap smog near the ground. Leaving a little later or taking a quieter road can mean
          breathing less of it.
        </p>
      )}

      <div className="endpoints">
        <EndpointField
          which="start"
          endpoint={start}
          landmarks={landmarks}
          picking={picking === "start"}
          onPick={props.onPick}
          onLandmark={props.onLandmark}
          onRemove={props.onRemoveEndpoint}
        />
        <EndpointField
          which="end"
          endpoint={end}
          landmarks={landmarks}
          picking={picking === "end"}
          onPick={props.onPick}
          onLandmark={props.onLandmark}
          onRemove={props.onRemoveEndpoint}
        />
        <button
          type="button"
          className="icon-button swap-button"
          aria-label="Swap start and destination"
          title="Swap start and destination"
          disabled={!start && !end}
          onClick={props.onSwap}
        >
          <SwapIcon />
        </button>
      </div>

      {!start && (
        <button type="button" className="locate-button" onClick={props.onLocate} disabled={props.locating}>
          <LocateIcon />
          {props.locating ? "Finding you…" : "Use my location as the start"}
        </button>
      )}

      {notice && (
        <p className="trip-notice" role="status">
          {notice}
        </p>
      )}

      <fieldset className="mode-picker">
        <legend>Travel mode</legend>
        <div className="mode-options">
          {modes.map((m) => (
            <label key={m.mode} className="mode-option" data-disabled={!m.available || undefined}>
              <input
                type="radio"
                name="mode"
                value={m.mode}
                checked={mode === m.mode}
                disabled={!m.available}
                onChange={() => props.onMode(m.mode)}
              />
              <span>{MODE_NAME[m.mode]}</span>
            </label>
          ))}
        </div>
        {unavailable.map((m) => (
          <p key={m.mode} className="mode-note">
            {MODE_NAME[m.mode]} isn&rsquo;t available yet.
          </p>
        ))}
      </fieldset>

      <div className="trip-actions">
        <button
          type="button"
          className="button button-primary compare-button"
          disabled={!ready || comparing}
          aria-busy={comparing}
          onClick={props.onCompare}
        >
          {comparing ? "Comparing routes…" : ready ? "Compare routes" : "Choose a start and destination"}
        </button>
        {(start || end) && (
          <button type="button" className="text-button" onClick={props.onClearTrip}>
            Clear trip
          </button>
        )}
      </div>

      {showIntro && demoTrip && (
        <button type="button" className="trip-sample" onClick={props.onDemoTrip}>
          <span className="trip-sample-title">Try a sample trip</span>
          <span className="trip-sample-detail">
            {demoTrip.start.name} to {demoTrip.end.name}, {MODE_VERB[demoTrip.mode]}
          </span>
        </button>
      )}
    </section>
  );
}
