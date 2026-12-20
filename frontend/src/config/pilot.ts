/**
 * Pilot content the frontend owns: named places, the default demo trip,
 * mode notes and links for known data sources.
 *
 * M3's /v1/context does not send these (yet). When it does, its values win:
 * see normalizeContext in api/client.ts. Nothing here is a measurement.
 */
import type { Landmark, Mode, ModeInfo } from "../api/types";

export const PILOT_NAME = "Central Delhi pilot";

/** Longest trip the pilot accepts, from the shared README. */
export const MAX_ROUTE_M = 10_000;

/** Target round-trip distances offered in the loop selector (metres).
 * Capped at 5 km in the UI because ORS loops in Delhi regularly overshoot target length by 10–80%. */
export const LOOP_DISTANCES_M = [2000, 3000, 5000] as const;

/** Target distances offered in Mystery Run mode (metres). */
export const MYSTERY_DISTANCES_M = [3000, 5000] as const;

/** Real place coordinates (WGS84, [lon, lat]) used for the place pickers. */
export const LANDMARKS: Landmark[] = [
  { id: "india-gate", name: "India Gate", coord: [77.2295, 28.6129] },
  { id: "lodhi-garden", name: "Lodhi Garden", coord: [77.2197, 28.5918] },
  { id: "khan-market", name: "Khan Market", coord: [77.2273, 28.6003] },
  { id: "humayuns-tomb", name: "Humayun's Tomb", coord: [77.2507, 28.5933] },
  { id: "jln-stadium", name: "Jawaharlal Nehru Stadium", coord: [77.2344, 28.5828] },
  { id: "safdarjung-tomb", name: "Safdarjung's Tomb", coord: [77.2106, 28.5893] },
];

export const DEFAULT_DEMO_TRIP: { start_id: string; end_id: string; mode: Mode } = {
  start_id: "india-gate",
  end_id: "lodhi-garden",
  mode: "run",
};

/** Typical adult breathing rates by effort, from M1's README. */
export const DEFAULT_MODES: ModeInfo[] = [
  { mode: "walk", available: true, breathing_rate_l_min: 20, note: null },
  { mode: "run", available: true, breathing_rate_l_min: 50, note: "Uses walking paths at an assumed 8 km/h running pace." },
  { mode: "cycle", available: false, breathing_rate_l_min: 40, note: "Cycling is available with live routing." },
];

/** Links and roles for sources the API names by string only. */
export const SOURCE_INFO: Record<string, { url: string; role: string }> = {
  OpenAQ: { url: "https://openaq.org", role: "Station PM2.5 measurements" },
  "Open-Meteo (CAMS)": { url: "https://open-meteo.com/en/docs/air-quality-api", role: "Hourly regional PM2.5 forecast" },
  openrouteservice: { url: "https://openrouteservice.org", role: "Route alternatives" },
  "OpenStreetMap contributors": { url: "https://www.openstreetmap.org/copyright", role: "Map and route data" },
};

