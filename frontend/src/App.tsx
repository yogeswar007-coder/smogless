/**
 * App shell: owns state (see state.ts), talks to the API client, and hands
 * plain props to the components. Components never fetch.
 */
import { Component, useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import type { ContextResponse, DataMode, Landmark, LonLat, Mode, Place } from "./api/types";
import { ApiError, compare, getContext, nearbyPlaces, reversePlace, usingFixtures } from "./api/client";
import { initialState, isLoopTrip, reducer, type ContextState, type Endpoint, type UiTripType, type Which } from "./state";
import { endpointProblem, insideBBox } from "./lib/geo";
import { formatDateIST, formatTimeIST, isoDateIST } from "./lib/format";
import { SCHOOL_EARLIEST_TIME, dayLabel, nextHalfHour, pickTripDate, schoolWindowStart } from "./lib/tripDate";
import { pinLabel, placeLabel } from "./lib/places";
import { BUNDLED_DEMO_LINK, parseTripLink, resolvePlace, tripLinkSearch } from "./lib/tripLink";
import RouteMap from "./components/RouteMap";
import TripControls, { SCHOOL_TIMES, endpointName } from "./components/TripControls";
import RouteComparison from "./components/RouteComparison";
import { schoolPlan } from "./components/ArrivalPlanner";
import { nearestIndoor, type IndoorState, type IndoorTrip } from "./components/IndoorPlaces";
import { indoorTripSummary } from "./lib/indoorTrip";
import { POOR_PM25, cleanestMeanAt, formatTargetKm, pickNextLoopSeed } from "./lib/compare";
import AirFooter, { medianReading } from "./components/AirFooter";
import Drawer, { type DrawerId } from "./components/Drawer";
import { pm25Band } from "./lib/aqi";
import RunningCompanion from "./components/RunningCompanion";
import SmogCalendar from "./components/SmogCalendar";
import { Frost, Lights, SnowToggle, Snowfall, ThemeToggle, WinterScene, useSnowSetting, useTheme } from "./components/Winter";

// ---------------------------------------------------------------------------
// Small pieces only the shell uses
// ---------------------------------------------------------------------------

/** The data source, with words phones drop (in .data-badge-long) to fit beside the wordmark. */
function badgeText(mode: DataMode, anchorUtc: string): ReactNode {
  switch (mode) {
    case "synthetic":
      return "Synthetic demo data";
    case "recorded":
      return (
        <>
          Recorded<span className="data-badge-long"> replay</span>, {formatDateIST(anchorUtc)}
        </>
      );
    case "live":
      return (
        <>
          Live<span className="data-badge-long">, measured</span> {formatTimeIST(anchorUtc)} IST
        </>
      );
  }
}

/**
 * The header's way into today's air: the band most of the zone is breathing,
 * and underneath, where the numbers come from (live, recorded or demo).
 */
function TodayButton({ context, open, onOpen }: { context: ContextState; open: boolean; onOpen: () => void }) {
  if (context.status !== "ready") return null;
  const { data_mode, anchor_utc, stations } = context.data;
  const typical = medianReading(stations.map((s) => s.pm25_ug_m3).filter((v): v is number => v !== null));
  const band = pm25Band(typical);
  return (
    <button type="button" className="today-button" aria-haspopup="dialog" aria-expanded={open} onClick={onOpen}>
      <span className="today-swatch" style={{ background: band?.color ?? "transparent" }} aria-hidden="true" />
      <span className="today-text">
        <span className="today-band">
          {band ? band.label : "Today’s"}
          <span className="today-band-tail"> air{band ? " now" : ""}</span>
        </span>
        <span className="today-source" data-mode={data_mode}>
          <span className="visually-hidden">Data source: </span>
          {badgeText(data_mode, anchor_utc)}
        </span>
      </span>
      <svg className="today-chevron" viewBox="0 0 12 8" width="10" height="7" aria-hidden="true">
        <path d="M1.5 1.5L6 6l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

/** Keeps a WebGL failure inside the map area instead of blanking the app. */
class MapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="map-fallback" role="status">
          <p className="map-fallback-title">The map stopped working.</p>
          <p>Reload the page to try again. Your browser may not support WebGL.</p>
        </div>
      );
    }
    return this.props.children;
  }
}

function landmarkById(context: ContextResponse, id: string): Landmark | undefined {
  return context.landmarks.find((l) => l.id === id);
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

/** The trip in the address bar when the page opened (read once). */
const LINK = parseTripLink(window.location.search);

/** Which data the app asks for: ?data= wins, then the build setting, then synthetic. */
const DATA_MODE: DataMode =
  LINK.data ?? (["live", "recorded", "synthetic"].includes(import.meta.env.VITE_DATA_MODE) ? import.meta.env.VITE_DATA_MODE : "synthetic");

export default function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [windowStart, setWindowStart] = useState(() => new URLSearchParams(window.location.search).get("window") ?? "");
  /** School walk: when school starts (IST "HH:MM"), or null for an ordinary trip. */
  const [school, setSchool] = useState<string | null>(LINK.school && SCHOOL_TIMES.includes(LINK.school) ? LINK.school : null);
  const [snow, setSnow] = useSnowSetting();
  const [theme, setTheme] = useTheme();
  const [drawer, setDrawer] = useState<DrawerId | null>(null);
  // Where the answer puts its time strip (under the map) and its haze (over the map).
  const [stripSlot, setStripSlot] = useState<HTMLElement | null>(null);
  const [hazeSlot, setHazeSlot] = useState<HTMLElement | null>(null);
  /** False until the shared link has been applied, so we don't overwrite it first. */
  const linkApplied = useRef(false);
  /** Departure time from the link, applied once results arrive. */
  const pendingAt = useRef<string | null>(LINK.at);
  const requestCounter = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const loadContext = useCallback((signal?: AbortSignal) => {
    dispatch({ type: "context_loading" });
    getContext({ data_mode: DATA_MODE, ...(DATA_MODE === "recorded" && LINK.replay ? { replay_id: LINK.replay } : {}) }, signal)
      .then((data) => dispatch({ type: "context_loaded", data }))
      .catch((err: unknown) => {
        if (signal?.aborted) return;
        const message =
          err instanceof ApiError && err.kind === "no_snapshot"
            ? "There's no live air data right now."
            : err instanceof ApiError
              ? err.message
              : "Something went wrong while loading air-quality data.";
        dispatch({ type: "context_failed", message });
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadContext(controller.signal);
    return () => controller.abort();
  }, [loadContext]);

  const context = state.context.status === "ready" ? state.context.data : null;
  const defaultTrip = context ? pickTripDate(context) : null;
  const localInput = (value: number) => `${isoDateIST(new Date(value).toISOString())}T${formatTimeIST(new Date(value).toISOString())}`;
  const earliest = context ? Math.ceil(Math.max(Date.now(), Date.parse(context.anchor_utc)) / 60_000) * 60_000 : 0;
  const latest = context?.coverage_utc ? Date.parse(context.coverage_utc[1]) - 211 * 60_000 : null;
  // Default: the next morning at 06:00, or the next half hour if that has passed.
  const firstStart = Math.min(nextHalfHour(earliest), latest ?? Number.POSITIVE_INFINITY);
  const defaultWindow = defaultTrip && "date" in defaultTrip ? `${defaultTrip.date}T06:00` : localInput(firstStart);
  const activeWindow = windowStart || (context?.data_mode === "live" && Date.parse(`${defaultWindow}+05:30`) < earliest ? localInput(firstStart) : defaultWindow);
  const live = context?.data_mode === "live";

  /** Cancel any comparison still running: its inputs are about to change. */
  const cancelInFlight = () => {
    inFlight.current?.abort();
    inFlight.current = null;
  };

  const runCompare = (
    start: LonLat,
    end: LonLat | null,
    mode: Mode,
    overrides?: { tripType?: UiTripType; targetDistanceM?: number; loopSeed?: number | null; optimizeDeparture?: boolean },
  ) => {
    if (!context) return;
    const tripType = overrides?.tripType ?? state.tripType;
    const targetDistanceM = overrides?.targetDistanceM ?? state.targetDistanceM;
    const loopSeed = overrides?.loopSeed !== undefined ? overrides.loopSeed : state.loopSeed;
    const optimizeDeparture = overrides?.optimizeDeparture ?? tripType === "mystery";
    if (tripType === "point_to_point" && !end) return;
    cancelInFlight();
    const controller = new AbortController();
    inFlight.current = controller;
    const requestId = ++requestCounter.current;
    dispatch({ type: "compare_started", requestId, optimizeDeparture });
    // On a school walk, never send a live window that begins at or after the school bell.
    let compareWindow = activeWindow;
    if (context.data_mode === "live" && school && !isLoopTrip(tripType)) {
      const hhmm = compareWindow.slice(11, 16);
      if (hhmm < SCHOOL_EARLIEST_TIME || hhmm >= school) {
        const snapped = schoolWindowStart(earliest, latest, compareWindow.slice(0, 10));
        if (snapped) {
          compareWindow = snapped;
          setWindowStart(snapped);
        }
      }
    }
    // Live data: the next morning that's wholly ahead of the latest reading and inside the forecast.
    const trip = context.data_mode === "live" ? { date: compareWindow.slice(0, 10) } : pickTripDate(context);
    if ("problem" in trip) {
      dispatch({ type: "compare_failed", requestId, error: new ApiError("no_snapshot", trip.problem) });
      return;
    }
    const replay = context.data_mode === "recorded" && context.replay ? { replay_id: context.replay.replay_id } : {};
    // M3's test scenarios only exist for synthetic data on the real API.
    const scenario = !usingFixtures && context.data_mode === "synthetic" && LINK.scenario ? { scenario: LINK.scenario } : {};
    const windowParams = context.data_mode === "live" ? { start_time_local: compareWindow.slice(11, 16) } : {};
    if (context.data_mode === "live") {
      const selected = Date.parse(`${compareWindow}+05:30`);
      if (!Number.isFinite(selected) || selected < earliest || (latest !== null && selected > latest)) {
        dispatch({ type: "compare_failed", requestId, error: new ApiError("unsupported", "Choose a departure window within the available forecast.") });
        return;
      }
      const params = new URLSearchParams(window.location.search);
      params.set("window", compareWindow);
      window.history.replaceState(null, "", `${window.location.pathname}?${params}`);
    }
    const tripPayload = isLoopTrip(tripType)
      ? {
          trip_type: "loop" as const,
          target_distance_m: targetDistanceM,
          ...(tripType === "mystery" && typeof loopSeed === "number" ? { loop_seed: loopSeed } : {}),
        }
      : { end: end! };
    compare(
      { start, ...tripPayload, mode, date_local: trip.date, data_mode: context.data_mode, include_arrival_plans: true, ...scenario, ...replay, ...windowParams },
      controller.signal,
    )
      .then((data) => dispatch({ type: "compare_succeeded", requestId, data }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const error = err instanceof ApiError ? err : new ApiError("unknown", "The comparison failed unexpectedly.");
        dispatch({ type: "compare_failed", requestId, error });
      });
  };

  // --- Trip inputs -----------------------------------------------------------

  const isLoop = isLoopTrip(state.tripType);
  const isMystery = state.tripType === "mystery";
  const otherEndpoint = (which: Which) => (isLoop ? null : which === "start" ? state.end : state.start);

  /** Validates and sets an endpoint; returns false (and explains why) if rejected. */
  const trySetEndpoint = (which: Which, endpoint: Endpoint): boolean => {
    if (!context) return false;
    const problem = endpointProblem(endpoint.coord, otherEndpoint(which)?.coord ?? null, context.pilot.bbox, context.pilot.max_route_m);
    if (problem) {
      dispatch({ type: "notice", message: problem });
      return false;
    }
    cancelInFlight();
    dispatch({ type: "endpoint_set", which, endpoint });
    return true;
  };

  const handleMapClick = (point: LonLat) => {
    const target: Which | null = isLoop
      ? (state.picking ?? (!state.start ? "start" : null))
      : (state.picking ?? (!state.start ? "start" : !state.end ? "end" : null));
    if (!target) {
      dispatch({
        type: "notice",
        message: isLoop
          ? "Starting point is set. Drag the marker to move it, or use the pick button in the panel."
          : "Both points are set. Drag a marker to move it, or use the pick buttons in the panel.",
      });
      return;
    }
    trySetEndpoint(target, { coord: point, landmarkId: null });
  };

  /**
   * Start from where the person is. The position is used once, to set the
   * start pin, and is never stored. Outside the pilot zone, the usual
   * endpoint check explains why it can't be used.
   */
  const [locating, setLocating] = useState(false);
  const locateStart = () => {
    if (!("geolocation" in navigator)) {
      dispatch({ type: "notice", message: "This browser can't share your location. Pick a start on the map instead." });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const here: LonLat = [pos.coords.longitude, pos.coords.latitude];
        if (context && !insideBBox(here, context.pilot.bbox)) {
          dispatch({ type: "notice", message: "You're outside the area we cover (the dashed box on the map). Pick a start inside it." });
          return;
        }
        trySetEndpoint("start", { coord: here, landmarkId: null });
      },
      (err) => {
        setLocating(false);
        dispatch({
          type: "notice",
          message:
            err.code === err.PERMISSION_DENIED
              ? "Location access is off for this site. Pick a start on the map instead."
              : "We couldn't find your location. Pick a start on the map instead.",
        });
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  };

  /** Remove one pin. Results for the old trip are cleared, and the map waits for a new point. */
  const removeEndpoint = (which: Which) => {
    cancelInFlight();
    dispatch({ type: "endpoint_cleared", which });
  };

  const handleLandmark = (which: Which, landmarkId: string) => {
    if (!context) return;
    if (landmarkId === "") {
      removeEndpoint(which);
      return;
    }
    const landmark = landmarkById(context, landmarkId);
    if (landmark) trySetEndpoint(which, { coord: landmark.coord, landmarkId });
  };

  /**
   * A pin dropped on the map, dragged, or set from GPS gets its street address,
   * like ride apps show. Asked once the pin has stayed put for a moment; a
   * failed lookup just leaves "Dropped pin".
   */
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const controller = new AbortController();
    for (const which of ["start", "end"] as const) {
      const endpoint = state[which];
      if (!endpoint || endpoint.landmarkId !== null || endpoint.name) continue;
      const coord = endpoint.coord;
      timers.push(
        setTimeout(() => {
          reversePlace(coord, controller.signal)
            .then((place) => {
              if (place) dispatch({ type: "endpoint_named", which, coord, name: pinLabel(place) });
            })
            .catch(() => {});
        }, 400),
      );
    }
    return () => {
      timers.forEach(clearTimeout);
      controller.abort();
    };
    // Re-run only when a pin moves, is replaced, or gets its name.
  }, [state.start?.coord, state.end?.coord, state.start?.name, state.end?.name]);

  /**
   * Indoor places near the start, asked for only when every route at the
   * chosen time is Poor air or worse (the panel then offers them).
   */
  const [indoor, setIndoor] = useState<IndoorState | null>(null);
  /** Places whose path from the start is drawn, in the order they were picked. */
  const [selectedIndoor, setSelectedIndoor] = useState<string[]>([]);
  const [indoorTrips, setIndoorTrips] = useState<Record<string, IndoorTrip>>({});
  const readyData = state.compare.status === "ready" ? state.compare.data : null;
  const cleanestNow = readyData ? cleanestMeanAt(readyData, state.slot) : null;
  // Sample data has no backend to search places, so the section stays hidden there.
  const indoorWanted = !usingFixtures && cleanestNow !== null && cleanestNow >= POOR_PM25 && !!state.start;
  const startCoord = state.start?.coord ?? null;
  useEffect(() => {
    setSelectedIndoor([]);
    if (!indoorWanted || !startCoord) {
      setIndoor(null);
      return;
    }
    const controller = new AbortController();
    setIndoor({ status: "loading" });
    nearbyPlaces(startCoord, controller.signal)
      .then((places) => setIndoor({ status: "ready", places }))
      .catch(() => {
        if (!controller.signal.aborted) setIndoor({ status: "error" });
      });
    return () => controller.abort();
  }, [indoorWanted, startCoord]);
  // Memoised: a new array each render would redraw the map pins every time.
  const indoorOnMap = useMemo(
    () => (indoor?.status === "ready" && startCoord ? nearestIndoor(indoor.places, startCoord) : []),
    [indoor, startCoord],
  );

  // A new comparison (new trip, mode or time window) makes old paths stale.
  useEffect(() => {
    setSelectedIndoor([]);
    setIndoorTrips({});
  }, [readyData]);

  /**
   * Show or hide the path from the start to an indoor place. The path comes
   * from /v1/compare with the main comparison's date, start times and mode,
   * so its numbers follow the time strip. Fetched once per place.
   */
  const toggleIndoor = (id: string) => {
    if (selectedIndoor.includes(id)) {
      setSelectedIndoor((ids) => ids.filter((x) => x !== id));
      return;
    }
    setSelectedIndoor((ids) => [...ids, id]);
    const place = indoorOnMap.find((p) => p.id === id);
    const known = indoorTrips[id];
    if (!place || !startCoord || !readyData || !context || (known && known.status !== "error")) return;
    const first = readyData.options[0]?.departure_utc;
    if (!first) return;
    setIndoorTrips((trips) => ({ ...trips, [id]: { status: "loading" } }));
    compare({
      start: startCoord,
      end: place.coord,
      mode: state.mode,
      date_local: isoDateIST(first),
      data_mode: context.data_mode,
      ...(context.data_mode === "live" ? { start_time_local: formatTimeIST(first) } : {}),
      ...(context.data_mode === "recorded" && context.replay ? { replay_id: context.replay.replay_id } : {}),
    })
      .then((data) => setIndoorTrips((trips) => ({ ...trips, [id]: { status: "ready", data } })))
      .catch((err: unknown) =>
        setIndoorTrips((trips) => ({
          ...trips,
          [id]: { status: "error", kind: err instanceof ApiError ? err.kind : "unknown" },
        })),
      );
  };
  // Paths ready to draw, in pick order; memoised so the map isn't redrawn every render.
  const indoorPaths = useMemo(
    () =>
      selectedIndoor.flatMap((id) => {
        const trip = indoorTrips[id];
        const summary = trip?.status === "ready" ? indoorTripSummary(trip.data, state.slot) : null;
        return summary ? [{ id, coords: summary.coords }] : [];
      }),
    [selectedIndoor, indoorTrips, state.slot],
  );

  /** An address from search: keep its name so the panel and share text say "Hauz Khas Village", not "Dropped pin". */
  const handlePlace = (which: Which, place: Place) => {
    const { title } = placeLabel(place);
    trySetEndpoint(which, { coord: place.coord, landmarkId: null, name: title });
  };

  const demoTrip = (() => {
    if (!context?.demo_trip) return null;
    const start = landmarkById(context, context.demo_trip.start_id);
    const end = landmarkById(context, context.demo_trip.end_id);
    return start && end ? { start, end, mode: context.demo_trip.mode } : null;
  })();
  /** True when the current trip already is the demo trip, so offering it again would not help. */
  const onDemoTrip =
    !!demoTrip &&
    state.start?.landmarkId === demoTrip.start.id &&
    state.end?.landmarkId === demoTrip.end.id &&
    state.mode === demoTrip.mode;

  const runDemoTrip = () => {
    if (!demoTrip) return;
    const start = { coord: demoTrip.start.coord, landmarkId: demoTrip.start.id };
    const end = { coord: demoTrip.end.coord, landmarkId: demoTrip.end.id };
    dispatch({ type: "trip_set", start, end, mode: demoTrip.mode, tripType: "point_to_point" });
    runCompare(start.coord, end.coord, demoTrip.mode, { tripType: "point_to_point" });
  };

  const runDemoLoop = () => {
    if (!context) return;
    const indiaGate = landmarkById(context, "india-gate") ?? context.landmarks[0];
    if (!indiaGate) return;
    const start = { coord: indiaGate.coord, landmarkId: indiaGate.id };
    dispatch({ type: "trip_set", start, end: null, mode: "run", tripType: "loop", targetDistanceM: 5000, loopSeed: null });
    runCompare(start.coord, null, "run", { tripType: "loop", targetDistanceM: 5000, loopSeed: null, optimizeDeparture: false });
  };

  const discoverMystery = (startOverride: Endpoint | null = state.start, distanceM = state.targetDistanceM) => {
    if (!context || !startOverride) return;
    const targetDistanceM = distanceM === 3000 || distanceM === 5000 ? distanceM : 5000;
    const seed = pickNextLoopSeed(state.loopSeed);
    dispatch({ type: "trip_set", start: startOverride, end: null, mode: "run", tripType: "mystery", targetDistanceM, loopSeed: seed });
    runCompare(startOverride.coord, null, "run", { tripType: "mystery", targetDistanceM, loopSeed: seed, optimizeDeparture: true });
  };

  const runDemoMystery = () => {
    if (!context) return;
    const indiaGate = landmarkById(context, "india-gate") ?? context.landmarks[0];
    if (!indiaGate) return;
    discoverMystery({ coord: indiaGate.coord, landmarkId: indiaGate.id }, 5000);
  };

  /**
   * Turning School walk on picks Walk and, on live data, a 06:30 start, so the
   * compared times lead up to the start of school. Changing the time only changes
   * which deadline the results open on.
   */
  const changeSchool = (start: string | null) => {
    const turningOn = start !== null && school === null;
    setSchool(start);
    if (start === null) return;
    if (turningOn && state.mode !== "walk" && context?.modes.some((m) => m.mode === "walk" && m.available)) {
      cancelInFlight();
      dispatch({ type: "mode_set", mode: "walk" });
    }
    if (live) {
      const hhmm = activeWindow.slice(11, 16);
      if (turningOn || hhmm < SCHOOL_EARLIEST_TIME || hhmm >= start) {
        const morning = schoolWindowStart(earliest, latest, activeWindow.slice(0, 10));
        if (morning) setWindowStart(morning);
      }
    }
  };

  const compareCurrent = () => {
    if (isMystery) {
      discoverMystery();
    } else if (isLoop) {
      if (state.start) runCompare(state.start.coord, null, state.mode);
    } else if (state.start && state.end) {
      runCompare(state.start.coord, state.end.coord, state.mode);
    }
  };

  // --- Shareable link ----------------------------------------------------------

  // Open the trip from the link once context has loaded; compare if it is complete.
  useEffect(() => {
    if (!context || linkApplied.current) return;
    linkApplied.current = true;
    const start = LINK.start ? resolvePlace(LINK.start, context.landmarks) : null;
    const mode = LINK.mode && context.modes.find((m) => m.mode === LINK.mode)?.available ? LINK.mode : state.mode;
    if (LINK.loop !== null) {
      setSchool(null);
      const linkTripType: UiTripType = LINK.mystery ? "mystery" : "loop";
      const linkMode: Mode = LINK.mystery ? "run" : mode;
      const linkDistance = LINK.mystery && LINK.loop !== 3000 && LINK.loop !== 5000 ? 5000 : LINK.loop;
      const linkSeed = LINK.mystery ? (LINK.seed ?? pickNextLoopSeed(null)) : null;
      const problem =
        LINK.start && !start
          ? "This link names a place we don't know, so it was left out."
          : start
            ? endpointProblem(start.coord, null, context.pilot.bbox, context.pilot.max_route_m)
            : null;
      if (start && !problem) {
        dispatch({ type: "trip_set", start, end: null, mode: linkMode, tripType: linkTripType, targetDistanceM: linkDistance, loopSeed: linkSeed });
        runCompare(start.coord, null, linkMode, {
          tripType: linkTripType,
          targetDistanceM: linkDistance,
          loopSeed: linkSeed,
          optimizeDeparture: LINK.mystery,
        });
        return;
      }
      dispatch({ type: "trip_type_set", tripType: linkTripType });
      dispatch({ type: "target_distance_set", distanceM: linkDistance });
      if (linkSeed !== null) dispatch({ type: "loop_seed_set", seed: linkSeed });
      if (linkMode !== state.mode) dispatch({ type: "mode_set", mode: linkMode });
      if (problem) dispatch({ type: "notice", message: problem });
      return;
    }
    const end = LINK.end ? resolvePlace(LINK.end, context.landmarks) : null;
    if (!LINK.start && !LINK.end) return;
    const problem =
      (LINK.start && !start) || (LINK.end && !end)
        ? "This link names a place we don't know, so it was left out."
        : start && end
          ? endpointProblem(end.coord, start.coord, context.pilot.bbox, context.pilot.max_route_m) ??
            endpointProblem(start.coord, end.coord, context.pilot.bbox, context.pilot.max_route_m)
          : null;
    if (start && end && !problem) {
      dispatch({ type: "trip_set", start, end, mode, tripType: "point_to_point" });
      runCompare(start.coord, end.coord, mode, { tripType: "point_to_point" });
      return;
    }
    if (mode !== state.mode) dispatch({ type: "mode_set", mode });
    if (start && !problem) dispatch({ type: "endpoint_set", which: "start", endpoint: start });
    if (end && !problem) dispatch({ type: "endpoint_set", which: "end", endpoint: end });
    if (problem) dispatch({ type: "notice", message: problem });
    // runCompare and state.mode are read once here on purpose: this runs a single time.
  }, [context]);

  const results = state.compare.status === "ready" ? state.compare.data : null;

  // Apply the link's departure time once, when its results arrive.
  useEffect(() => {
    if (!results || !pendingAt.current) return;
    const slot = results.options.findIndex((o) => formatTimeIST(o.departure_utc) === pendingAt.current);
    pendingAt.current = null;
    if (slot >= 0) dispatch({ type: "slot_set", slot });
  }, [results]);

  // A school walk opens on its plan: the time and route that get there before school starts with the least smog.
  useEffect(() => {
    if (!results || !school || isLoop) return;
    const plan = schoolPlan(results, school);
    if (!plan || plan.slot < 0) return;
    dispatch({ type: "slot_set", slot: plan.slot });
    dispatch({ type: "route_selected", routeId: plan.routeId });
    // Only when new results arrive: after that, the person's own picks stand.
  }, [results]);

  // Keep the address bar in step with the trip, without adding history entries.
  const selectedAt = results?.options[state.slot] ? formatTimeIST(results.options[state.slot]!.departure_utc) : null;
  useEffect(() => {
    if (!linkApplied.current) return;
    const search = tripLinkSearch(window.location.search, {
      start: state.start,
      end: state.end,
      tripType: state.tripType,
      targetDistanceM: state.targetDistanceM,
      loopSeed: state.loopSeed,
      mode: state.mode,
      at: selectedAt,
      school: isLoop ? null : school,
    });
    if (search !== window.location.search) window.history.replaceState(null, "", `${window.location.pathname}${search}`);
  }, [state.start, state.end, state.tripType, state.targetDistanceM, state.loopSeed, state.mode, selectedAt, school, isLoop]);

  // --- Render ----------------------------------------------------------------

  const showIntro = (isLoop ? !state.start : !state.start && !state.end) && state.compare.status === "idle";

  const comparison = context ? (
    <RouteComparison
      compare={state.compare}
      slot={state.slot}
      selectedRouteId={state.selectedRouteId}
      onSlot={(slot) => dispatch({ type: "slot_set", slot })}
      canUseDemo={!!demoTrip && !onDemoTrip && !isLoop}
      canUseBundledDemo={!usingFixtures}
      isLoop={isLoop}
      isMystery={isMystery}
      targetDistanceM={state.targetDistanceM}
      isFixtureData={usingFixtures}
      onShuffleMystery={() => discoverMystery()}
      mode={state.mode}
      schoolStart={isLoop ? null : school}
      onSchoolStart={(time) => changeSchool(time)}
      tripName={
        isMystery
          ? `${endpointName(state.start, context.landmarks)} ${formatTargetKm(state.targetDistanceM)} mystery run`
          : isLoop
            ? `${endpointName(state.start, context.landmarks)} ${formatTargetKm(state.targetDistanceM)} loop`
            : `${endpointName(state.start, context.landmarks)} to ${endpointName(state.end, context.landmarks)}`
      }
      validation={context.validation}
      center={[(context.pilot.bbox[0] + context.pilot.bbox[2]) / 2, (context.pilot.bbox[1] + context.pilot.bbox[3]) / 2]}
      onSelectRoute={(routeId) => dispatch({ type: "route_selected", routeId })}
      onRetry={compareCurrent}
      start={state.start?.coord ?? null}
      indoor={indoor}
      selectedIndoor={selectedIndoor}
      indoorTrips={indoorTrips}
      onToggleIndoor={toggleIndoor}
      onDemoTrip={runDemoTrip}
      drawer={drawer}
      onDrawer={setDrawer}
      stripSlot={stripSlot}
      hazeSlot={hazeSlot}
    />
  ) : null;

  // A new answer (or none) closes whatever was open about the old one; today's air stays.

  useEffect(() => {
    setDrawer((open) => (open === "today" || open === "calendar" ? open : null));
  }, [state.compare.status, results]);

  const answering = !!context && state.compare.status !== "idle";

  return (
    <div className="app" data-theme={theme} data-answering={answering || undefined}>
      <header className="app-header">
        <div className="wordmark">
          <h1>
            <svg className="wordmark-mark" viewBox="0 0 32 32" aria-hidden="true">
              <ellipse cx="16" cy="28.5" rx="9.5" ry="6.5" fill="#f6f8fa" />
              <path d="M9.5 22.8Q16 25.4 22.5 22.8L22.8 25.3Q16 27.6 9.2 25.3Z" fill="#d8443b" />
              <circle cx="16" cy="15.5" r="7.5" fill="#ffffff" />
              <path d="M10.2 10.4Q10.5 4.5 16 4.5Q21.5 4.5 21.8 10.4Z" fill="#d8443b" />
              <rect x="9" y="9.2" width="14" height="2.8" rx="1.4" fill="#ffffff" />
              <circle cx="16" cy="4.2" r="2.1" fill="#ffffff" />
              <circle cx="13.5" cy="13.6" r="1.15" fill="#16202c" />
              <circle cx="18.5" cy="13.6" r="1.15" fill="#16202c" />
              <path d="M9.4 16.4L11.4 16.4M20.6 16.4L22.6 16.4" stroke="#006a5b" strokeWidth="1.2" strokeLinecap="round" />
              <path
                d="M11 15.6Q16 14.5 21 15.6L20.3 20.1Q16 22 11.7 20.1Z"
                fill="#3ccfae"
                stroke="#006a5b"
                strokeWidth="0.9"
                strokeLinejoin="round"
              />
              <path d="M12.7 17.8H19.3" stroke="#006a5b" strokeWidth="0.85" strokeLinecap="round" opacity="0.65" />
            </svg>
            Smogless
          </h1>
          <p>Breathe less smog on your morning walk, run or ride.</p>
        </div>
        <TodayButton
          context={state.context}
          open={drawer === "today"}
          onOpen={() => setDrawer(drawer === "today" ? null : "today")}
        />
        <ThemeToggle theme={theme} onChange={setTheme} />
        <SnowToggle on={snow} onChange={setSnow} />
        <Lights />
      </header>

      {/* One column, read top to bottom: the trip, then the answer, then the way to go. */}
      <aside className="app-side" aria-label="Trip planner">
        {state.context.status === "loading" && (
          <div className="panel-section status" role="status">
            <p>Loading air-quality data for the pilot zone…</p>
          </div>
        )}

        {state.context.status === "error" && (
          <div className="panel-section status" role="alert">
            <p className="status-error">{state.context.message}</p>
            <p>Air-quality data is needed before routes can be compared.</p>
            <div className="status-actions">
              <button type="button" className="button button-secondary" onClick={() => loadContext()}>
                Try again
              </button>
              {!usingFixtures && (
                <a className="button button-secondary" href={BUNDLED_DEMO_LINK}>
                  Use sample data instead
                </a>
              )}
            </div>
          </div>
        )}

        {context && (
          <TripControls
            landmarks={context.landmarks}
            modes={context.modes}
            tripType={state.tripType}
            targetDistanceM={state.targetDistanceM}
            start={state.start}
            end={state.end}
            mode={state.mode}
            picking={state.picking}
            notice={state.notice}
            comparing={state.compare.status === "loading"}
            showIntro={showIntro}
            collapsed={state.compare.status === "ready" || state.compare.status === "loading"}
            onChangeTrip={() => {
              // Edit the trip: places and Walk/Run stay filled in, only the old results go.
              cancelInFlight();
              dispatch({ type: "trip_edit" });
            }}
            demoTrip={demoTrip}
            onDemoTrip={runDemoTrip}
            onDemoLoop={runDemoLoop}
            onDemoMystery={runDemoMystery}
            onTripType={(tripType) => {
              cancelInFlight();
              if (isLoopTrip(tripType)) setSchool(null);
              dispatch({ type: "trip_type_set", tripType });
            }}
            onTargetDistance={(distanceM) => {
              cancelInFlight();
              dispatch({ type: "target_distance_set", distanceM });
            }}
            onPick={(which) => dispatch({ type: "picking_set", which })}
            onLandmark={handleLandmark}
            onPlace={handlePlace}
            bbox={context.pilot.bbox}
            onRemoveEndpoint={removeEndpoint}
            onLocate={locateStart}
            locating={locating}
            onSwap={() => {
              cancelInFlight();
              dispatch({ type: "endpoints_swapped" });
            }}
            onClearTrip={() => {
              cancelInFlight();
              dispatch({ type: "trip_cleared" });
            }}
            onMode={(mode) => {
              cancelInFlight();
              dispatch({ type: "mode_set", mode });
            }}
            school={school}
            onSchool={changeSchool}
            onCompare={compareCurrent}
            when={live ? { value: activeWindow, earliest, latest, onChange: setWindowStart } : null}
            whenLabel={live ? `${dayLabel(activeWindow.slice(0, 10))}, ${activeWindow.slice(11, 16)}` : null}
          />
        )}
        {answering && comparison}
        {/* Discoverable tools: Running companion & December smog calendar, always one click away. */}
        {context && (
          <section className="side-tools" aria-label="Explore air and running tools">
            <h3 className="side-tools-heading">Explore</h3>
            <RunningCompanion
              context={context}
              data={results}
              slot={state.slot}
              selectedRouteId={state.selectedRouteId}
              schoolStart={isLoop ? null : school}
              canPlay={!usingFixtures}
              canMystery={context.data_mode === "live" && !usingFixtures && state.compare.status !== "loading"}
              onMystery={(distance) => {
                const landmark = landmarkById(context, "india-gate") ?? context.landmarks[0];
                const start = state.start ?? (landmark ? { coord: landmark.coord, landmarkId: landmark.id } : null);
                if (start) discoverMystery(start, distance);
              }}
              onApply={(slot, routeId) => {
                dispatch({ type: "slot_set", slot });
                dispatch({ type: "route_selected", routeId });
              }}
            />
            <button
              type="button"
              className="side-tool-card"
              aria-haspopup="dialog"
              aria-expanded={drawer === "calendar"}
              onClick={() => setDrawer(drawer === "calendar" ? null : "calendar")}
            >
              <span className="side-tool-icon" aria-hidden="true">
                <svg viewBox="0 0 20 20" width="18" height="18">
                  <rect x="3" y="4.5" width="14" height="12.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  <path d="M3 8.5h14M7 2.5v3M13 2.5v3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </span>
              <span className="side-tool-copy">
                <span className="side-tool-title">December smog calendar</span>
                <span className="side-tool-sub">Measured morning PM2.5 by day &amp; live stations</span>
              </span>
            </button>
          </section>
        )}
        {/* A snowy Delhi night at the foot of the panel: the snowman, India Gate and the Christmas trees. */}
        <WinterScene />
      </aside>

      {/* The morning, under the map: the answer draws its time strip here (a portal), like a scrubber. */}
      {answering && <section className="app-strip" ref={setStripSlot} aria-label="When to leave" />}

      {context && drawer === "today" && (
        <Drawer title="Today’s air" onClose={() => setDrawer(null)}>
          <WinterScene />
          <AirFooter context={context} results={results} />
          <SmogCalendar />
        </Drawer>
      )}

      {context && drawer === "calendar" && (
        <Drawer title="December smog calendar" onClose={() => setDrawer(null)}>
          <SmogCalendar />
          <AirFooter context={context} results={results} />
        </Drawer>
      )}

      <main className="app-map">
        {context && (
          <MapBoundary>
            <RouteMap
              airMap={context.air_map}
              bbox={context.pilot.bbox}
              theme={theme}
              pilotName={context.pilot.name}
              stations={context.stations}
              start={state.start}
              end={state.end}
              isLoop={isLoop}
              picking={state.picking}
              routes={results?.routes ?? null}
              option={results?.options[state.slot]}
              selectedRouteId={state.selectedRouteId}
              onMapClick={handleMapClick}
              onEndpointDrag={(which, point) => trySetEndpoint(which, { coord: point, landmarkId: null })}
              onEndpointRemove={removeEndpoint}
              onRouteSelect={(routeId) => dispatch({ type: "route_selected", routeId })}
              onCancelPicking={() => dispatch({ type: "picking_set", which: null })}
              indoor={indoorOnMap}
              selectedIndoor={selectedIndoor}
              indoorPaths={indoorPaths}
              onIndoorSelect={toggleIndoor}
            />
          </MapBoundary>
        )}
        {/* The answer hazes the map over at smoggier times (a portal target). */}
        <div className="map-haze-slot" ref={setHazeSlot} />
        {context && <Frost />}
        {snow && <Snowfall />}
      </main>
    </div>
  );
}
