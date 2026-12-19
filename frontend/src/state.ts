/**
 * All UI state and every way it can change, in one reducer.
 *
 * Rules this file enforces:
 * - Changing an endpoint or the mode throws away old scores (they no longer
 *   describe this trip) and waits for an explicit Compare.
 * - A compare response is only accepted if it belongs to the latest request,
 *   so a slow, stale response can never overwrite a newer one.
 * - Moving the departure slot only changes an index: no network involved.
 */
import type { ApiError } from "./api/client";
import type { CompareResponse, ContextResponse, LonLat, Mode } from "./api/types";
import { recommendedRouteId, summarizeSlot } from "./lib/compare";

export interface Endpoint {
  coord: LonLat;
  /** Landmark id when picked from the list; null for a point clicked on the map. */
  landmarkId: string | null;
  /** The place's name when it came from search, e.g. "Hauz Khas Village". */
  name?: string;
}

export type Which = "start" | "end";

export type ContextState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: ContextResponse };

export type CompareState =
  | { status: "idle" }
  | { status: "loading"; requestId: number }
  | { status: "error"; requestId: number; error: ApiError }
  | { status: "ready"; requestId: number; data: CompareResponse };

export interface State {
  context: ContextState;
  start: Endpoint | null;
  end: Endpoint | null;
  mode: Mode;
  /** Which endpoint the next map click sets; null when not picking. */
  picking: Which | null;
  compare: CompareState;
  /** Index into compare.data.options. */
  slot: number;
  selectedRouteId: string | null;
  /** One short message about the last input, e.g. a click outside the pilot zone. */
  notice: string | null;
}

export type Action =
  | { type: "context_loading" }
  | { type: "context_loaded"; data: ContextResponse }
  | { type: "context_failed"; message: string }
  | { type: "picking_set"; which: Which | null }
  | { type: "endpoint_set"; which: Which; endpoint: Endpoint }
  | { type: "endpoint_cleared"; which: Which }
  | { type: "endpoint_named"; which: Which; coord: LonLat; name: string }
  | { type: "endpoints_swapped" }
  | { type: "trip_cleared" }
  | { type: "trip_edit" }
  | { type: "trip_set"; start: Endpoint; end: Endpoint; mode: Mode }
  | { type: "mode_set"; mode: Mode }
  | { type: "notice"; message: string | null }
  | { type: "compare_started"; requestId: number }
  | { type: "compare_succeeded"; requestId: number; data: CompareResponse }
  | { type: "compare_failed"; requestId: number; error: ApiError }
  | { type: "slot_set"; slot: number }
  | { type: "route_selected"; routeId: string };

export const initialState: State = {
  context: { status: "loading" },
  start: null,
  end: null,
  mode: "run",
  picking: null,
  compare: { status: "idle" },
  slot: 0,
  selectedRouteId: null,
  notice: null,
};

/** Results no longer match the inputs: drop them. */
const RESET_RESULTS = {
  compare: { status: "idle" } as CompareState,
  selectedRouteId: null,
  notice: null,
};

/** After setting one endpoint, the next click should fill the other if it's empty. */
function nextPicking(start: Endpoint | null, end: Endpoint | null): Which | null {
  if (!start) return "start";
  if (!end) return "end";
  return null;
}

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "context_loading":
      return { ...state, context: { status: "loading" } };
    case "context_loaded":
      return { ...state, context: { status: "ready", data: action.data } };
    case "context_failed":
      return { ...state, context: { status: "error", message: action.message } };

    case "picking_set":
      return { ...state, picking: action.which, notice: null };

    case "endpoint_set": {
      const start = action.which === "start" ? action.endpoint : state.start;
      const end = action.which === "end" ? action.endpoint : state.end;
      return { ...state, ...RESET_RESULTS, start, end, picking: nextPicking(start, end) };
    }
    case "endpoint_named": {
      // A looked-up address only labels the pin: results stay, and it is dropped if the pin moved meanwhile.
      const current = state[action.which];
      if (!current || current.coord[0] !== action.coord[0] || current.coord[1] !== action.coord[1]) return state;
      return { ...state, [action.which]: { ...current, name: action.name } };
    }
    case "endpoint_cleared": {
      const start = action.which === "start" ? null : state.start;
      const end = action.which === "end" ? null : state.end;
      return { ...state, ...RESET_RESULTS, start, end, picking: action.which };
    }
    case "endpoints_swapped":
      return { ...state, ...RESET_RESULTS, start: state.end, end: state.start, picking: null };
    case "trip_edit":
      // Back to the form with everything still filled in: only the old results go.
      return { ...state, ...RESET_RESULTS, picking: null };
    case "trip_cleared":
      return { ...state, ...RESET_RESULTS, start: null, end: null, picking: null, slot: 0 };
    case "trip_set":
      return { ...state, ...RESET_RESULTS, start: action.start, end: action.end, mode: action.mode, picking: null };
    case "mode_set":
      return action.mode === state.mode ? state : { ...state, ...RESET_RESULTS, mode: action.mode };

    case "notice":
      return { ...state, notice: action.message };

    case "compare_started":
      return { ...state, compare: { status: "loading", requestId: action.requestId }, notice: null, picking: null };
    case "compare_succeeded": {
      if (!isCurrent(state, action.requestId)) return state;
      const slot = Math.min(state.slot, Math.max(action.data.options.length - 1, 0));
      const first = action.data.options[slot];
      return {
        ...state,
        compare: { status: "ready", requestId: action.requestId, data: action.data },
        slot,
        // Start on the route the headline suggests (a tie under 2% suggests the fastest).
        selectedRouteId:
          recommendedRouteId(summarizeSlot(action.data, slot)) ?? first?.fastest_route_id ?? action.data.routes[0]?.route_id ?? null,
      };
    }
    case "compare_failed":
      if (!isCurrent(state, action.requestId)) return state;
      return { ...state, compare: { status: "error", requestId: action.requestId, error: action.error } };

    case "slot_set":
      return action.slot === state.slot ? state : { ...state, slot: action.slot };
    case "route_selected":
      return { ...state, selectedRouteId: action.routeId };
  }
}

/** Only the request that is currently loading may write its result. */
function isCurrent(state: State, requestId: number): boolean {
  return state.compare.status === "loading" && state.compare.requestId === requestId;
}
