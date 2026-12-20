/**
 * Basemap: OpenFreeMap's "positron" style (OpenStreetMap data, no API key),
 * recoloured as a snow-covered Delhi.
 *
 * MapLibre is only the renderer; OpenFreeMap serves the tiles. We fetch their
 * style JSON and override a few paint properties by layer id, so the map
 * recedes and our route lines carry all the colour.
 */
import type { StyleSpecification, LayerSpecification } from "maplibre-gl";

export const BASEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

/**
 * Delhi under snow (Winter Hacks edition): white land and rooftops, roads
 * cleared to grey slush, water iced over blue. Parks stay green so they
 * still read as parks. Route lines remain the only strong colour.
 */
const HAZE = {
  land: "#F5F8FB",
  residential: "#F0F4F8",
  park: "#CFE2D5",
  wood: "#C2DACB",
  water: "#BCD2E8",
  building: "#E6ECF2",
  buildingEdge: "#CFD9E4",
  roadMinor: "#DFE5EC",
  roadMajor: "#D3DBE4",
  roadCasing: "#C3CDD8",
  path: "#E6EBF1",
  rail: "#C9D2DC",
  label: "#4D5A6B",
  labelHalo: "#F5F8FB",
};

/**
 * The same city on a December night: deep navy land, roads as faint
 * lamplit lines, parks a dark pine. Route lines and fairy lights glow on it.
 */
const NIGHT: typeof HAZE = {
  land: "#0E1A2B",
  residential: "#112034",
  park: "#12352F",
  wood: "#113029",
  water: "#173A5C",
  building: "#16263B",
  buildingEdge: "#1F3350",
  roadMinor: "#1D2E47",
  roadMajor: "#2A4062",
  roadCasing: "#223653",
  path: "#18283F",
  rail: "#263A55",
  label: "#8EA2BC",
  labelHalo: "#0E1A2B",
};

export type Theme = "night" | "dawn";

/** Paint overrides keyed by positron layer id. */
function paintFor(p: typeof HAZE): Record<string, Record<string, unknown>> {
  return {
    background: { "background-color": p.land },
    park: { "fill-color": p.park },
    landcover_wood: { "fill-color": p.wood },
    landuse_residential: { "fill-color": p.residential },
    water: { "fill-color": p.water },
    waterway: { "line-color": p.water },
    building: { "fill-color": p.building, "fill-outline-color": p.buildingEdge },
    highway_path: { "line-color": p.path },
    highway_minor: { "line-color": p.roadMinor },
    highway_major_casing: { "line-color": p.roadCasing },
    highway_major_inner: { "line-color": p.roadMajor },
    highway_major_subtle: { "line-color": p.roadCasing },
    highway_motorway_casing: { "line-color": p.roadCasing },
    highway_motorway_inner: { "line-color": p.roadMajor },
    highway_motorway_subtle: { "line-color": p.roadCasing },
    railway: { "line-color": p.rail },
    railway_transit: { "line-color": p.rail },
    railway_service: { "line-color": p.rail },
    // Airport runways render as bright white bars in positron; fold them into the land.
    "aeroway-runway": { "line-color": p.building },
    "aeroway-runway-casing": { "line-color": p.building },
    "aeroway-taxiway": { "line-color": p.building },
    "aeroway-area": { "fill-color": p.residential },
    // Tunnels, bridges and piers keep positron's light greys unless named here.
    tunnel_motorway_casing: { "line-color": p.roadCasing },
    tunnel_motorway_inner: { "line-color": p.roadMajor },
    highway_motorway_bridge_casing: { "line-color": p.roadCasing },
    highway_motorway_bridge_inner: { "line-color": p.roadMajor },
    road_area_pier: { "fill-color": p.land },
    road_pier: { "line-color": p.land },
  };
}

const PAINT = paintFor(HAZE);

/**
 * Every paint property to set for a theme, as [layer id, property, value].
 * Applied to the live map, so switching theme keeps the route layers.
 */
export function themePaint(layers: { id: string; type: string }[], theme: Theme): [string, string, unknown][] {
  const p = theme === "night" ? NIGHT : HAZE;
  const named = paintFor(p);
  const out: [string, string, unknown][] = [];
  for (const layer of layers) {
    const override = named[layer.id];
    if (override) {
      for (const [k, v] of Object.entries(override)) out.push([layer.id, k, v]);
    } else if (layer.type === "symbol") {
      out.push([layer.id, "text-color", p.label], [layer.id, "text-halo-color", p.labelHalo]);
    }
  }
  return out;
}


/** Layers that add noise at city scale and never help pick a route. */
const HIDDEN = new Set([
  "boundary_2",
  "boundary_3",
  "boundary_disputed",
  "highway-shield-non-us",
  "highway-shield-us-interstate",
  "road_shield_us",
  "airport",
  // White hatching on rail lines competes with our route lines.
  "railway_dashline",
  "railway_transit_dashline",
  "railway_service_dashline",
  // City-level names ("New Delhi") are noise at neighbourhood zoom and collide with stations.
  "label_city",
  "label_city_capital",
  "label_state",
]);

function tuneLayer(layer: LayerSpecification): LayerSpecification {
  const tuned = { ...layer } as LayerSpecification & {
    paint?: Record<string, unknown>;
    layout?: Record<string, unknown>;
  };
  if (HIDDEN.has(layer.id)) {
    tuned.layout = { ...tuned.layout, visibility: "none" };
  }
  const override = PAINT[layer.id];
  if (override) tuned.paint = { ...tuned.paint, ...override };
  if (layer.type === "symbol") {
    tuned.paint = {
      ...tuned.paint,
      "text-color": HAZE.label,
      "text-halo-color": HAZE.labelHalo,
      "text-halo-width": 1.2,
      "text-halo-blur": 0,
    };
  }
  return tuned as LayerSpecification;
}

/** Pure: returns a recoloured copy of the positron style. */
export function tuneBasemap(style: StyleSpecification): StyleSpecification {
  return { ...style, layers: style.layers.map(tuneLayer) };
}

/** Fetch positron and recolour it. Throws if the tile host is unreachable. */
export async function loadBasemapStyle(signal?: AbortSignal): Promise<StyleSpecification> {
  const res = await fetch(BASEMAP_STYLE_URL, { signal });
  if (!res.ok) throw new Error(`Basemap style request failed (${res.status})`);
  return tuneBasemap((await res.json()) as StyleSpecification);
}
