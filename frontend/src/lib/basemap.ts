/**
 * Basemap: OpenFreeMap's "positron" style (OpenStreetMap data, no API key),
 * recoloured into BreathRoute's quiet winter-haze palette.
 *
 * MapLibre is only the renderer; OpenFreeMap serves the tiles. We fetch their
 * style JSON and override a few paint properties by layer id, so the map
 * recedes and our route lines carry all the colour.
 */
import type { StyleSpecification, LayerSpecification } from "maplibre-gl";

export const BASEMAP_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

const HAZE = {
  land: "#E7EAED",
  residential: "#E3E6EA",
  // Parks and woods in a pale winter sage: visible for finding your way
  // (Lodhi Garden, the India Gate lawns), still quieter than any route line.
  park: "#D2E2D4",
  wood: "#C9DCCC",
  water: "#C8D2DA",
  building: "#DCE0E4",
  buildingEdge: "#D0D5DB",
  roadMinor: "#F3F4F6",
  roadMajor: "#FAFBFC",
  roadCasing: "#CDD3D9",
  path: "#EDEFF2",
  rail: "#D3D8DD",
  label: "#5A6472",
  labelHalo: "#E9ECEF",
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
