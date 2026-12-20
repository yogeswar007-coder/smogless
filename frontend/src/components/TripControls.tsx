/**
 * Trip setup: start, destination, travel mode and the Compare action.
 *
 * Every map interaction has a keyboard equivalent here: a search box for each
 * endpoint (preset places plus addresses). The rest of the trip reads as one
 * sentence of native dropdowns ("Run a 5 km loop, leaving tomorrow from 06:00"),
 * so only what applies to this kind of trip is on screen.
 */
import "./TripControls.css";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Landmark, Mode, ModeInfo, Place } from "../api/types";
import { isLoopTrip, type Endpoint, type UiTripType, type Which } from "../state";
import { ApiError, searchPlaces } from "../api/client";
import { LOOP_DISTANCES_M, MYSTERY_DISTANCES_M } from "../config/pilot";
import { formatTargetKm } from "../lib/compare";
import { haversineM, insideBBox, type BBox } from "../lib/geo";
import { distinctPlaces, matchingLandmarks, placeLabel } from "../lib/places";
import { SCHOOL_EARLIEST_TIME, SCHOOL_TIMES, windowChoices } from "../lib/tripDate";
export { SCHOOL_TIMES };

interface TripControlsProps {
  landmarks: Landmark[];
  modes: ModeInfo[];
  tripType: UiTripType;
  targetDistanceM: number;
  start: Endpoint | null;
  end: Endpoint | null;
  mode: Mode;
  picking: Which | null;
  notice: string | null;
  comparing: boolean;
  showIntro: boolean;
  /** Show a one-line summary instead of the form, so results sit above the fold. */
  collapsed: boolean;
  /** Back to the form with the trip still filled in. */
  onChangeTrip: () => void;
  /** Live data only: when the eight compared start times begin. Null hides the row. */
  when: WhenChoice | null;
  /** "Tomorrow, 06:00" on the collapsed trip card; null when there is no choice to show. */
  whenLabel: string | null;
  demoTrip: { start: Landmark; end: Landmark; mode: Mode } | null;
  onDemoTrip: () => void;
  onDemoLoop: () => void;
  onDemoMystery: () => void;
  onTripType: (tripType: UiTripType) => void;
  onTargetDistance: (distanceM: number) => void;
  onPick: (which: Which | null) => void;
  onLandmark: (which: Which, landmarkId: string) => void;
  /** Set an endpoint from an address search result. */
  onPlace: (which: Which, place: Place) => void;
  /** Pilot area [west, south, east, north]. */
  bbox: BBox;
  onRemoveEndpoint: (which: Which) => void;
  /** Set the start from the phone's location. */
  onLocate: () => void;
  locating: boolean;
  onSwap: () => void;
  onClearTrip: () => void;
  onMode: (mode: Mode) => void;
  /** School walk: when school starts (IST "HH:MM"), or null for an ordinary trip. */
  school: string | null;
  onSchool: (start: string | null) => void;
  onCompare: () => void;
}

const DEFAULT_SCHOOL_TIME = "08:00";

/**
 * School run: the same comparison, planned around when school starts. Ticking it
 * picks Walk and an earlier start, and the results open on "Getting to school
 * on time". One-way trips only: a loop has no school to reach.
 */
function SchoolLine({ school, onSchool }: { school: string | null; onSchool: (start: string | null) => void }) {
  return (
    <div className="school-row" data-active={school ? "true" : undefined}>
      <label className="school-toggle">
        <span className="school-toggle-copy">
          <span className="school-toggle-title">School run</span>
          <span className="school-toggle-hint">Plan around the morning bell</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch-input"
          checked={!!school}
          onChange={(e) => onSchool(e.target.checked ? DEFAULT_SCHOOL_TIME : null)}
        />
      </label>
      {school && (
        <label className="school-bell">
          <span className="school-bell-label">School starts at</span>
          <select className="school-bell-select" value={school} onChange={(e) => onSchool(e.target.value)}>
            {SCHOOL_TIMES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

export interface WhenChoice {
  /** "YYYY-MM-DDTHH:MM" in IST */
  value: string;
  /** UTC ms bounds from the latest reading and the forecast */
  earliest: number;
  latest: number | null;
  onChange: (value: string) => void;
}

/**
 * Day and start time for the eight compared departures (every 30 minutes),
 * presented as a paired two-cell control matching the endpoints card above it.
 * On a school run, only morning departures strictly before the bell are offered.
 */
function WhenField({ when, school }: { when: WhenChoice; school: string | null }) {
  const allDays = windowChoices(when.earliest, when.latest);
  const days = school
    ? allDays
        .map((d) => ({ ...d, times: d.times.filter((t) => t >= SCHOOL_EARLIEST_TIME && t < school) }))
        .filter((d) => d.times.length > 0)
    : allDays;
  const date = when.value.slice(0, 10);
  const time = when.value.slice(11, 16);
  const day = days.find((d) => d.date === date) ?? days[0];
  if (!day) return null;
  // A start time from a shared link may be off the half hour: keep it choosable unless past the school bell.
  const canKeep = !school || (time >= SCHOOL_EARLIEST_TIME && time < school);
  const times = day.date === date && canKeep && !day.times.includes(time) ? [time, ...day.times].sort() : day.times;
  const chosen = day.date === date && times.includes(time) ? time : times[0]!;
  const pickDay = (next: string) => {
    const target = days.find((d) => d.date === next)!;
    when.onChange(`${next}T${target.times.includes(chosen) ? chosen : target.times[0]}`);
  };
  return (
    <div className="when-card">
      <label className="when-cell">
        <span className="when-cell-label">Day</span>
        <select
          className="when-select"
          aria-label="Leaving day"
          value={day.date}
          onChange={(e) => pickDay(e.target.value)}
        >
          {days.map((d) => (
            <option key={d.date} value={d.date}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
      <label className="when-cell">
        <span className="when-cell-label">Leave from</span>
        <select
          className="when-select when-select-time"
          aria-label="Leaving time"
          value={chosen}
          onChange={(e) => when.onChange(`${day.date}T${e.target.value}`)}
        >
          {times.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function ModeIcon({ mode }: { mode: Mode }) {
  if (mode === "walk") {
    return (
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
        <circle cx="10.5" cy="4" r="1.6" fill="currentColor" />
        <path
          d="M9.8 7.2l-1.4 4.2 3.2 2.4.8 3.7M8.4 11.4L6.2 17.5M12.8 9.8l-2.6-2.4-2.8 1.8"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (mode === "run") {
    return (
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
        <circle cx="12.5" cy="4" r="1.6" fill="currentColor" />
        <path
          d="M11 7.2l-2.2 3.6 3.4 2.2-1 4.5M8.8 10.8L5.2 14M6.5 8.8l2.5-1.6h2.8l2.2 2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <circle cx="5.2" cy="14" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="14.8" cy="14" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M5.2 14l3.5-5.5h3.8L14.8 14M8.7 8.5L10.4 14M11.6 6h2.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const MODE_NAME: Record<Mode, string> = {
  walk: "Walk",
  run: "Run",
  cycle: "Cycle",
};
const TRIP_TYPES: { type: UiTripType; label: string }[] = [
  { type: "point_to_point", label: "One way" },
  { type: "loop", label: "Round trip" },
  { type: "mystery", label: "Mystery run" },
];
const MODE_VERB: Record<Mode, string> = {
  walk: "walking",
  run: "running",
  cycle: "cycling",
};
const MODE_GERUND: Record<Mode, string> = {
  walk: "Walking",
  run: "Running",
  cycle: "Cycling",
};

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

function BackIcon() {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
      <path
        d="M12.5 4.5L7 10l5.5 5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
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
  labelOverride?: string;
  endpoint: Endpoint | null;
  landmarks: Landmark[];
  picking: boolean;
  onPick: (which: Which | null) => void;
  onLandmark: (which: Which, landmarkId: string) => void;
  onPlace: (which: Which, place: Place) => void;
  onRemove: (which: Which) => void;
  /** The area we compare routes in. Search can return places just outside it; those aren't offered. */
  bbox: BBox;
  /** School walk: the destination is the school, so say so in the empty search box. */
  school?: boolean;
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

function PinIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <path
        d="M10 18s5.5-5.2 5.5-9.5a5.5 5.5 0 10-11 0C4.5 12.8 10 18 10 18z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <circle cx="10" cy="8.5" r="1.8" fill="currentColor" />
    </svg>
  );
}

/** Wait this long after the last keystroke before searching (the API allows 2 requests a second). */
const SEARCH_DELAY_MS = 300;
const MIN_QUERY = 2;

type Suggestion =
  | {
      key: string;
      kind: "landmark";
      title: string;
      detail: string;
      landmarkId: string;
    }
  | { key: string; kind: "place"; title: string; detail: string; place: Place };

type SearchState = { status: "idle" | "searching" | "done" } | { status: "error"; message: string };

/**
 * A start or destination field you can type into, like a ride app's.
 * Suggestions: the preset places that match, then addresses from Amazon
 * Location Service. Keyboard: arrows move, Enter picks, Escape closes.
 */
function EndpointField({
  which,
  labelOverride,
  endpoint,
  landmarks,
  picking,
  onPick,
  onLandmark,
  onPlace,
  onRemove,
  bbox,
  school,
}: EndpointFieldProps) {
  const id = `endpoint-${which}`;
  const listId = `${id}-options`;
  const label = labelOverride ?? (which === "start" ? "Start" : "Destination");
  // null while not editing: the field then shows the chosen place's name.
  const [query, setQuery] = useState<string | null>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  /** How many matches fell outside the area, to explain an empty list. */
  const [outside, setOutside] = useState(0);
  const [search, setSearch] = useState<SearchState>({ status: "idle" });
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const editing = query !== null;
  const current = endpoint ? endpointName(endpoint, landmarks) : "";
  // What the box held when focused. Until the person changes it, the field is
  // "untouched": no search runs, and a pin's address arriving late still shows.
  const base = useRef("");
  const keepSelection = useRef(false);
  const untouched = editing && endpoint !== null && query === base.current;
  const typed = untouched ? "" : (query ?? "").trim();

  useEffect(() => {
    if (typed.length < MIN_QUERY) {
      setPlaces([]);
      setOutside(0);
      setSearch({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearch({ status: "searching" });
      searchPlaces(typed, controller.signal)
        .then((found) => {
          const distinct = distinctPlaces(found);
          const inside = distinct.filter((p) => insideBBox(p.coord, bbox));
          setPlaces(inside);
          setOutside(distinct.length - inside.length);
          setSearch({ status: "done" });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setPlaces([]);
          setOutside(0);
          const busy = err instanceof ApiError && err.kind === "rate_limited";
          setSearch({
            status: "error",
            message: busy
              ? "Too many searches at once. Wait a moment, then keep typing."
              : "Address search isn't available right now. Choose a place below or pick one on the map.",
          });
        });
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // bbox is fixed for the session; only the typed text starts a new search.
  }, [typed]);

  const suggestions: Suggestion[] =
    editing && !untouched
      ? [
          ...matchingLandmarks(typed, landmarks).map((l) => ({
            key: `l-${l.id}`,
            kind: "landmark" as const,
            title: l.name,
            detail: "",
            landmarkId: l.id,
          })),
          ...places.map((p, i) => ({
            key: `p-${i}-${p.id}`,
            kind: "place" as const,
            ...placeLabel(p),
            place: p,
          })),
        ]
      : [];
  const open = editing && !untouched && (suggestions.length > 0 || typed.length >= MIN_QUERY);

  const close = () => {
    setQuery(null);
    setActive(-1);
  };

  const choose = (s: Suggestion) => {
    if (s.kind === "landmark") onLandmark(which, s.landmarkId);
    else onPlace(which, s.place);
    close();
    input.current?.blur();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!suggestions.length) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (a + step + suggestions.length) % suggestions.length);
    } else if (e.key === "Enter" && untouched) {
      // Nothing changed: keep the place.
      e.preventDefault();
      close();
      input.current?.blur();
    } else if (e.key === "Enter") {
      const pick = suggestions[active] ?? (typed ? suggestions[0] : undefined);
      if (pick) {
        e.preventDefault();
        choose(pick);
      }
    } else if (e.key === "Escape" && editing) {
      e.preventDefault();
      close();
    }
  };

  const status =
    !editing || typed.length < MIN_QUERY
      ? ""
      : search.status === "searching"
        ? "Searching…"
        : search.status === "error"
          ? search.message
          : `${suggestions.length} ${suggestions.length === 1 ? "place" : "places"} found`;

  return (
    <div
      className="endpoint-field"
      data-which={which}
      data-picking={picking || undefined}
      data-open={open || undefined}
    >
      <span className="endpoint-glyph" aria-hidden="true" />
      <div className="endpoint-field-input">
        <label htmlFor={id} className="endpoint-field-label">
          {label}
        </label>
        <input
          ref={input}
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
          className="endpoint-search"
          placeholder={
            picking ? "Search, or tap the map" : school ? "Search for the school" : "Search a place or address"
          }
          value={editing && !untouched ? query : current}
          onFocus={(e) => {
            // Keep the chosen place in the box, selected: typing replaces it, leaving keeps it.
            const box = e.currentTarget;
            base.current = current;
            setQuery(current);
            box.setSelectionRange(0, box.value.length);
            keepSelection.current = true;
          }}
          onMouseUp={(e) => {
            // The click that focused the box would otherwise drop the selection.
            if (keepSelection.current) e.preventDefault();
            keepSelection.current = false;
          }}
          onBlur={() => {
            keepSelection.current = false;
            close();
          }}
          onChange={(e) => {
            keepSelection.current = false;
            setQuery(e.target.value);
            setActive(-1);
          }}
          onKeyDown={onKeyDown}
        />
        {!editing && endpoint && endpoint.landmarkId === null && !endpoint.name && (
          <p className="endpoint-coord">{formatCoord(endpoint.coord)}</p>
        )}
        <span className="visually-hidden" aria-live="polite">
          {status}
        </span>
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

      {open && (
        <div className="place-menu">
          {/* Clicking an option must not blur the input first, or the menu closes before the click lands. */}
          <ul
            id={listId}
            role="listbox"
            aria-label={`${label} suggestions`}
            className="place-options"
            onMouseDown={(e) => e.preventDefault()}
          >
            {suggestions.map((s, i) => (
              <li
                key={s.key}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className="place-option"
                data-kind={s.kind}
                onClick={() => choose(s)}
                onMouseEnter={() => setActive(i)}
              >
                <span className="place-option-icon" aria-hidden="true">
                  <PinIcon />
                </span>
                <span className="place-option-text">
                  <span className="place-option-title">{s.title}</span>
                  {s.detail && <span className="place-option-detail">{s.detail}</span>}
                </span>
              </li>
            ))}
          </ul>
          {typed.length >= MIN_QUERY && search.status !== "done" && (
            <p className="place-menu-note" data-error={search.status === "error" || undefined}>
              {search.status === "error" ? search.message : "Searching addresses…"}
            </p>
          )}
          {search.status === "done" && typed.length >= MIN_QUERY && suggestions.length === 0 && (
            <p className="place-menu-note">
              {outside > 0
                ? `“${typed}” is outside the area we cover. Try a place inside the dashed box on the map.`
                : `No places in the area we cover match “${typed}”. Try another name, or pick a point on the map.`}
            </p>
          )}
          {places.length > 0 && <p className="place-menu-credit">Addresses from Amazon Location Service</p>}
        </div>
      )}
    </div>
  );
}

/** Within this distance of a known place, a dropped pin is called "Near <place>". */
const NEAR_M = 400;

/** A place name people recognise: the landmark, "Near <landmark>", or "Dropped pin". */
export function endpointName(endpoint: Endpoint | null, landmarks: Landmark[]): string {
  if (!endpoint) return "Not set";
  if (endpoint.name) return endpoint.name;
  const named = landmarks.find((l) => l.id === endpoint.landmarkId);
  if (named) return named.name;
  const near = landmarks
    .map((l) => ({ l, d: haversineM(l.coord, endpoint.coord) }))
    .filter(({ d }) => d <= NEAR_M)
    .sort((a, b) => a.d - b.d)[0];
  return near ? `Near ${near.l.name}` : "Dropped pin";
}

export default function TripControls(props: TripControlsProps) {
  const {
    landmarks,
    modes,
    tripType,
    targetDistanceM,
    start,
    end,
    mode,
    picking,
    notice,
    comparing,
    showIntro,
    demoTrip,
  } = props;
  const isLoop = isLoopTrip(tripType);
  const isMystery = tripType === "mystery";
  const targetLabel = formatTargetKm(targetDistanceM);
  const distances = isMystery ? MYSTERY_DISTANCES_M : LOOP_DISTANCES_M;

  if (props.collapsed) {
    const from = endpointName(start, landmarks);
    const to = endpointName(end, landmarks);
    // Like a ride app once you've picked: the trip is one card, and tapping it goes back to editing.
    return (
      <section className="panel-section trip-compact" aria-label="Your trip">
        <button
          type="button"
          className="trip-card"
          onClick={props.onChangeTrip}
          aria-label={
            isMystery
              ? `Change mystery run: ${from}, ${targetLabel} running loop${props.whenLabel ? `, ${props.whenLabel}` : ""}`
              : isLoop
                ? `Change loop: ${from}, ${targetLabel} loop, ${MODE_VERB[mode]}${props.whenLabel ? `, ${props.whenLabel}` : ""}`
                : `Change trip: ${from} to ${to}, ${MODE_VERB[mode]}${props.school ? `, school starts at ${props.school}` : ""}${props.whenLabel ? `, ${props.whenLabel}` : ""}`
          }
        >
          <span className="trip-card-back" aria-hidden="true">
            <BackIcon />
          </span>
          <span className="trip-card-places" data-loop={isLoop || undefined}>
            <span className="trip-card-place" data-which="start">
              <span className="trip-card-name">{from}</span>
            </span>
            {!isLoop && (
              <span className="trip-card-place" data-which="end">
                <span className="trip-card-name">{to}</span>
              </span>
            )}
          </span>
          <span className="trip-card-meta">
            <span className="trip-card-mode">
              {isMystery
                ? `Mystery ${targetLabel} · Run`
                : isLoop
                  ? `${targetLabel} loop · ${MODE_GERUND[mode]}`
                  : props.school
                    ? `${MODE_GERUND[mode]} to school by ${props.school}`
                    : MODE_GERUND[mode]}
            </span>
            {props.whenLabel && <span className="trip-card-when">{props.whenLabel}</span>}
          </span>
        </button>
      </section>
    );
  }

  const ready = isLoop ? !!start : !!start && !!end;
  // Only display modes supported by the current data source.
  const usable = modes.filter((m) => m.available);

  return (
    <section className="panel-section trip" aria-labelledby="trip-heading">
      <h2 id="trip-heading" className="trip-heading">
        {isMystery ? "Ready for a mystery run?" : isLoop ? "Where are you starting?" : "Where are you going?"}
      </h2>
      {showIntro && (
        <p className="trip-lede">
          {isMystery
            ? "We'll find you a fresh loop, and the cleanest time to run it."
            : "Cold, still mornings trap smog near the ground. Leaving a little later or taking a quieter road can mean breathing less of it."}
        </p>
      )}

      <fieldset className="trip-tabs">
        <legend className="visually-hidden">Trip type</legend>
        {TRIP_TYPES.map((t) => (
          <label key={t.type} className="trip-tab">
            <input
              type="radio"
              name="trip_type"
              value={t.type}
              checked={tripType === t.type}
              onChange={() => props.onTripType(t.type)}
            />
            <span>{t.label}</span>
          </label>
        ))}
      </fieldset>

      <div className="endpoints" data-loop={isLoop || undefined}>
        <EndpointField
          which="start"
          labelOverride={isLoop ? "Start & finish" : undefined}
          endpoint={start}
          landmarks={landmarks}
          picking={picking === "start"}
          onPick={props.onPick}
          onLandmark={props.onLandmark}
          onPlace={props.onPlace}
          onRemove={props.onRemoveEndpoint}
          bbox={props.bbox}
        />
        {!isLoop && (
          <>
            <EndpointField
              which="end"
              endpoint={end}
              landmarks={landmarks}
              picking={picking === "end"}
              onPick={props.onPick}
              onLandmark={props.onLandmark}
              onPlace={props.onPlace}
              onRemove={props.onRemoveEndpoint}
              bbox={props.bbox}
              school={!!props.school}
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
          </>
        )}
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

      <div className="trip-options">
        {!isMystery && usable.length > 1 && (
          <fieldset className="segment-group">
            <legend className="visually-hidden">Travel mode</legend>
            <div className="segment-track">
              {usable.map((m) => (
                <label key={m.mode} className="segment-option">
                  <input
                    type="radio"
                    name="travel_mode"
                    value={m.mode}
                    checked={mode === m.mode}
                    onChange={() => props.onMode(m.mode)}
                  />
                  <ModeIcon mode={m.mode} />
                  <span>{MODE_NAME[m.mode]}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {isLoop && (
          <fieldset className="segment-group">
            <legend className="segment-label">Loop distance</legend>
            <div className="segment-track">
              {distances.map((d) => (
                <label key={d} className="segment-option segment-option-num">
                  <input
                    type="radio"
                    name="loop_distance"
                    value={d}
                    checked={targetDistanceM === d}
                    onChange={() => props.onTargetDistance(d)}
                  />
                  <span>{formatTargetKm(d)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {props.when ? (
          <WhenField when={props.when} school={isLoop ? null : props.school} />
        ) : (
          <p className="when-fixed">Comparing morning departures from 06:00 to 09:30.</p>
        )}

        {isLoop && <p className="trip-options-note">Loops follow real paths, so they can run a little longer.</p>}

        {!isLoop && <SchoolLine school={props.school} onSchool={props.onSchool} />}
      </div>

      <div className="trip-actions">
        <button
          type="button"
          className="button button-primary compare-button"
          disabled={!ready || comparing}
          aria-busy={comparing}
          onClick={props.onCompare}
        >
          {comparing
            ? isMystery
              ? "Finding a mystery loop…"
              : isLoop
                ? "Finding loops…"
                : "Comparing routes…"
            : ready
              ? isMystery
                ? "Discover mystery run"
                : isLoop
                  ? "Compare loops"
                  : "Compare routes"
              : isLoop
                ? "Choose a starting point"
                : "Choose a start and destination"}
        </button>
        {(start || (!isLoop && end)) && (
          <button type="button" className="text-button" onClick={props.onClearTrip}>
            {isMystery ? "Clear mystery run" : isLoop ? "Clear loop" : "Clear trip"}
          </button>
        )}
      </div>

      {showIntro && (isLoop || demoTrip) && (
        <p className="trip-sample-line">
          New here?{" "}
          <button
            type="button"
            className="text-link"
            onClick={isMystery ? props.onDemoMystery : isLoop ? props.onDemoLoop : props.onDemoTrip}
          >
            {isMystery
              ? "Try a 5 km mystery run from India Gate"
              : isLoop
                ? "Try a 5 km sample loop from India Gate"
                : `Try ${demoTrip!.start.name} to ${demoTrip!.end.name}, ${MODE_VERB[demoTrip!.mode]}`}
          </button>
        </p>
      )}
    </section>
  );
}
