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

/** Paint overrides keyed by positron layer id. */
const PAINT: Record<string, Record<string, unknown>> = {
  background: { "background-color": HAZE.land },
  park: { "fill-color": HAZE.park },
  landcover_wood: { "fill-color": HAZE.wood },
  landuse_residential: { "fill-color": HAZE.residential },
  water: { "fill-color": HAZE.water },
  waterway: { "line-color": HAZE.water },
  building: { "fill-color": HAZE.building, "fill-outline-color": HAZE.buildingEdge },
  highway_path: { "line-color": HAZE.path },
  highway_minor: { "line-color": HAZE.roadMinor },
  highway_major_casing: { "line-color": HAZE.roadCasing },
  highway_major_inner: { "line-color": HAZE.roadMajor },
  highway_major_subtle: { "line-color": HAZE.roadCasing },
  highway_motorway_casing: { "line-color": HAZE.roadCasing },
  highway_motorway_inner: { "line-color": HAZE.roadMajor },
  highway_motorway_subtle: { "line-color": HAZE.roadCasing },
  railway: { "line-color": HAZE.rail },
  railway_transit: { "line-color": HAZE.rail },
  railway_service: { "line-color": HAZE.rail },
  // Airport runways render as bright white bars in positron; fold them into the land.
  "aeroway-runway": { "line-color": HAZE.building },
  "aeroway-runway-casing": { "line-color": HAZE.building },
  "aeroway-taxiway": { "line-color": HAZE.building },
  "aeroway-area": { "fill-color": HAZE.residential },
};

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
