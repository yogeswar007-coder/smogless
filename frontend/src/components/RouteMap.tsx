/**
 * The map: basemap, pilot-zone mask, stations, trip endpoints and routes.
 *
 * The MapLibre instance is created exactly once. Later prop changes update
 * GeoJSON sources and DOM markers in place, so the map never resets or
 * flickers. It only re-frames when a *new* comparison arrives, never when
 * the departure slot or the selected route changes.
 */
import { useEffect, useRef, useState } from "react";
import { Map as MlMap, Marker, NavigationControl, Popup, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
// MapLibre finds its web worker relative to its own file, which breaks once a
// bundler moves files around. Vite bundles the worker and hands us its URL.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { Feature, FeatureCollection, LineString as GeoLine, Polygon } from "geojson";
import "maplibre-gl/dist/maplibre-gl.css";
import "./RouteMap.css";
import type { AirMap, DepartureOption, IndoorPlace, LonLat, Route, Station } from "../api/types";
import AirMapControl, { airFeatures } from "./AirMapControl";
import type { Endpoint, Which } from "../state";
import { loadBasemapStyle, themePaint, type Theme } from "../lib/basemap";
import { pm25Band } from "../lib/aqi";
import { formatDateIST, formatPm25, formatTimeIST } from "../lib/format";
import { boundsOf, haversineM, type BBox } from "../lib/geo";
import { formatMinutes, routeLabel, routeRole, type RouteRole } from "../lib/compare";

setWorkerUrl(maplibreWorkerUrl);

// Colours mirror tokens.css; MapLibre paint properties need literal values.
/** Overlay colours for each theme; the basemap has its own (lib/basemap). */
const PALETTE = {
  dawn: {
    fastest: "#1F4E9C",
    lower: "#00826F",
    alternative: "#76808D",
    lights: "#FFD166",
    indoorPath: "#2F80ED",
    casing: "#FFFFFF",
    maskFill: "#E9ECEF",
    maskEdge: "#5A6472",
  },
  // At night the lines brighten and the casing turns dark, so they glow on navy.
  night: {
    fastest: "#7FB0FF",
    lower: "#3CCFAE",
    alternative: "#8A97AA",
    lights: "#FFD166",
    indoorPath: "#4DA3FF",
    casing: "#0B1424",
    maskFill: "#050A14",
    maskEdge: "#46597A",
  },
} satisfies Record<Theme, Record<string, string>>;

type Palette = (typeof PALETTE)["dawn"];

interface RouteMapProps {
  airMap?: AirMap | null;
  bbox: BBox;
  theme: Theme;
  pilotName: string;
  stations: Station[];
  start: Endpoint | null;
  end: Endpoint | null;
  /** True for round-trip loops (single Start & finish marker, loop labels). */
  isLoop?: boolean;
  picking: Which | null;
  routes: Route[] | null;
  option: DepartureOption | undefined;
  selectedRouteId: string | null;
  onMapClick: (point: LonLat) => void;
  /** Returns false if the drop was rejected, so the marker snaps back. */
  onEndpointDrag: (which: Which, point: LonLat) => boolean;
  onEndpointRemove: (which: Which) => void;
  onRouteSelect: (routeId: string) => void;
  onCancelPicking: () => void;
  /** Indoor places offered in the panel (empty when not offered). */
  indoor: IndoorPlace[];
  /** Places whose path from the start is shown, and the paths loaded so far. */
  selectedIndoor: string[];
  indoorPaths: { id: string; coords: LonLat[] }[];
  onIndoorSelect: (id: string) => void;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** A world-sized polygon with the pilot zone cut out, used to dim everything outside it. */
function outsideMask([w, s, e, n]: BBox): Feature<Polygon> {
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
        [[w, s], [w, n], [e, n], [e, s], [w, s]],
      ],
    },
  };
}

function padBBox([w, s, e, n]: BBox, fraction: number): BBox {
  const dx = (e - w) * fraction;
  const dy = (n - s) * fraction;
  return [w - dx, s - dy, e + dx, n + dy];
}

/** Draw order: alternatives at the bottom, the selected route on top. */
const ROLE_ORDER: Record<RouteRole, number> = { alternative: 0, fastest: 1, lower: 2, both: 3 };

function routeFeatures(
  routes: Route[],
  option: DepartureOption | undefined,
  selectedId: string | null,
): FeatureCollection<GeoLine> {
  return {
    type: "FeatureCollection",
    features: routes.map((r) => {
      const role = routeRole(r.route_id, option);
      const selected = r.route_id === selectedId;
      return {
        type: "Feature",
        properties: { route_id: r.route_id, role, selected, sort: ROLE_ORDER[role] + (selected ? 10 : 0) },
        geometry: r.geometry,
      };
    }),
  };
}

/**
 * Where to pin a route's label: the vertex in the middle half of the route
 * that is farthest from every other route, so labels sit where lines diverge.
 */
function labelAnchor(route: Route, others: Route[]): LonLat {
  const coords = route.geometry.coordinates;
  const from = Math.floor(coords.length * 0.25);
  const to = Math.max(from + 1, Math.ceil(coords.length * 0.75));
  let best = coords[Math.floor(coords.length / 2)]!;
  let bestDistance = -1;
  for (let i = from; i < to; i++) {
    const p = coords[i]!;
    let nearest = Infinity;
    for (const other of others) {
      for (const q of other.geometry.coordinates) nearest = Math.min(nearest, haversineM(p, q));
    }
    if (nearest > bestDistance) {
      bestDistance = nearest;
      best = p;
    }
  }
  return best;
}

/** When labels collide, the more important one stays visible. */
const LABEL_PRIORITY: Record<RouteRole, number> = { both: 3, lower: 2, fastest: 1, alternative: 0 };

function overlaps(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

const LABEL_OFFSET_Y = -8;
const LABEL_EDGE_MARGIN = 8;

/**
 * Keep route labels readable: nudge a label sideways if it would cross the
 * map edge, lift it above a start/destination label it would cover, then
 * hide any label that still sits on top of a higher-priority one.
 */
function placeLabels(labels: { el: HTMLElement; marker: Marker; priority: number }[], container: HTMLElement) {
  const bounds = container.getBoundingClientRect();
  // Start and destination labels never move, so route labels work around them.
  const shown: DOMRect[] = [...container.querySelectorAll<HTMLElement>(".endpoint-label")].map((e) => e.getBoundingClientRect());
  for (const { el, marker } of [...labels].sort((a, b) => b.priority - a.priority)) {
    el.style.visibility = "visible";
    marker.setOffset([0, LABEL_OFFSET_Y]);
    const natural = el.getBoundingClientRect();
    const tooFarRight = natural.right - (bounds.right - LABEL_EDGE_MARGIN);
    const tooFarLeft = bounds.left + LABEL_EDGE_MARGIN - natural.left;
    let dx = Math.round(tooFarRight > 0 ? -tooFarRight : tooFarLeft > 0 ? tooFarLeft : 0);
    if (dx !== 0) marker.setOffset([dx, LABEL_OFFSET_Y]);
    let box = el.getBoundingClientRect();
    if (box.left < bounds.left + LABEL_EDGE_MARGIN) {
      dx += Math.ceil(bounds.left + LABEL_EDGE_MARGIN - box.left);
      marker.setOffset([dx, LABEL_OFFSET_Y]);
      box = el.getBoundingClientRect();
    }
    const blocker = shown.find((other) => overlaps(box, other));
    if (blocker) {
      marker.setOffset([dx, LABEL_OFFSET_Y - Math.ceil(box.bottom - blocker.top + 4)]);
      box = el.getBoundingClientRect();
    }
    if (
      box.top < bounds.top ||
      box.left < bounds.left ||
      box.right > bounds.right ||
      shown.some((other) => overlaps(box, other))
    ) {
      el.style.visibility = "hidden";
    } else {
      shown.push(box);
    }
  }
}

// ---------------------------------------------------------------------------
// DOM marker builders (MapLibre markers are plain DOM elements)
// ---------------------------------------------------------------------------

function stationMarkerElement(station: Station): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "station-marker";
  el.textContent = station.pm25_ug_m3 === null ? "–" : String(Math.round(station.pm25_ug_m3));
  const band = pm25Band(station.pm25_ug_m3);
  if (band) el.style.setProperty("--band", band.color);
  el.setAttribute(
    "aria-label",
    `${station.name}: ${band ? `${band.label} air, ` : ""}PM2.5 ${formatPm25(station.pm25_ug_m3)}, measured ${formatTimeIST(station.observed_at_utc)} IST`,
  );
  if (station.pm25_ug_m3 === null) el.dataset.missing = "true";
  return el;
}

/** A small pin for an indoor place: a dumbbell glyph, and the name when its path is shown. */
function indoorMarkerElement(place: IndoorPlace, focused: boolean): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "indoor-marker";
  if (focused) el.dataset.focused = "true";
  el.setAttribute("aria-label", `${place.name}, ${place.kind.toLowerCase()}: ${focused ? "hide" : "show"} the path there`);
  el.setAttribute("aria-pressed", String(focused));
  el.innerHTML =
    '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><g fill="currentColor"><rect x="1" y="7.5" width="2" height="5" rx="1"/><rect x="3.5" y="5" width="3" height="10" rx="1"/><rect x="13.5" y="5" width="3" height="10" rx="1"/><rect x="17" y="7.5" width="2" height="5" rx="1"/><rect x="6" y="9" width="8" height="2"/></g></svg>';
  if (focused) {
    const name = document.createElement("span");
    name.className = "indoor-marker-name";
    name.textContent = place.name;
    el.append(name);
  }
  return el;
}

function stationPopupContent(station: Station): HTMLElement {
  const root = document.createElement("div");
  root.className = "station-popup";
  const line = (className: string, text: string) => {
    const p = document.createElement("p");
    p.className = className;
    p.textContent = text;
    return p;
  };
  const band = pm25Band(station.pm25_ug_m3);
  const source = station.provider ? ` Source: ${station.provider}.` : "";
  root.append(
    line("station-popup-name", station.name),
    line("station-popup-value", band ? `${band.label} air: PM2.5 ${formatPm25(station.pm25_ug_m3)}` : `PM2.5 ${formatPm25(station.pm25_ug_m3)}`),
    line(
      "station-popup-meta",
      `Measured ${formatTimeIST(station.observed_at_utc)} IST, ${formatDateIST(station.observed_at_utc)}.${source}`,
    ),
  );
  return root;
}

/** A pin with its name and a remove button. The pin can be dragged; the button never starts a drag. */
function endpointElement(which: Which, onRemove: () => void, isLoop = false): HTMLDivElement {
  const name = isLoop ? "Start & finish" : which === "start" ? "Start" : "Destination";
  const removeLabel = isLoop ? "Remove start and finish" : `Remove ${name.toLowerCase()}`;
  const el = document.createElement("div");
  el.className = `endpoint endpoint-${which}`;
  const pin = document.createElement("span");
  pin.className = "endpoint-pin";
  pin.title = "Drag to move";
  const label = document.createElement("span");
  label.className = "endpoint-label";
  const text = document.createElement("span");
  text.textContent = name;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "endpoint-remove";
  remove.setAttribute("aria-label", removeLabel);
  remove.title = removeLabel;
  remove.textContent = "×";
  remove.addEventListener("pointerdown", (e) => e.stopPropagation());
  remove.addEventListener("mousedown", (e) => e.stopPropagation());
  remove.addEventListener("click", (e) => {
    e.stopPropagation();
    onRemove();
  });
  label.append(text, remove);
  el.append(pin, label);
  return el;
}

function routeLabelElement(route: Route, role: RouteRole, selected: boolean, isLoop: boolean, onSelect: () => void): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "route-label";
  el.dataset.role = role;
  if (selected) el.dataset.selected = "true";
  const name = document.createElement("span");
  name.className = "route-label-name";
  name.textContent = routeLabel(role, isLoop);
  const time = document.createElement("span");
  time.className = "route-label-time";
  time.textContent = formatMinutes(route.duration_s);
  el.append(name, time);
  el.setAttribute("aria-label", `${routeLabel(role, isLoop)} ${isLoop ? "loop" : "route"}, ${formatMinutes(route.duration_s)}`);
  el.setAttribute("aria-pressed", String(selected));
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    onSelect();
  });
  return el;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function RouteMap(props: RouteMapProps) {
  const { bbox, pilotName, stations, start, end, isLoop = false, picking, routes, option, selectedRouteId } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [airOpen, setAirOpen] = useState(false);
  const [airHour, setAirHour] = useState(0);
  const activeAirHour = Math.min(airHour, Math.max(0, (props.airMap?.hours.length ?? 1) - 1));
  useEffect(() => {
    const source = mapRef.current?.getSource("air-grid") as GeoJSONSource | undefined;
    if (!ready || !source) return;
    source.setData(airOpen && props.airMap ? airFeatures(props.airMap, activeAirHour) : { type: "FeatureCollection", features: [] });
  }, [ready, airOpen, props.airMap, activeAirHour]);

  // Handlers bound once to the map read the latest props through this ref.
  const latest = useRef(props);
  latest.current = props;

  // Create the map once.
  useEffect(() => {
    const controller = new AbortController();
    let map: MlMap | null = null;

    loadBasemapStyle(controller.signal)
      .then((style) => {
        if (!containerRef.current) return;
        // Start in the chosen theme, so a night visit never flashes a white map.
        for (const [id, prop, value] of themePaint(style.layers, latest.current.theme)) {
          const layer = style.layers.find((l) => l.id === id) as { paint?: Record<string, unknown> } | undefined;
          if (layer) layer.paint = { ...layer.paint, [prop]: value };
        }
        const m = new MlMap({
          container: containerRef.current,
          style,
          bounds: bbox,
          fitBoundsOptions: { padding: { top: 40, bottom: 40, right: 40, left: 40 } },
          maxBounds: padBBox(bbox, 0.6),
          minZoom: 11,
          maxZoom: 18,
          attributionControl: { compact: false },
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
        });
        map = m;
        m.touchZoomRotate.disableRotation();
        // Top right: the planner floats over the map's left side.
        m.addControl(new NavigationControl({ showCompass: false }), "top-right");
        m.on("load", () => {
          addOverlayLayers(m, bbox, PALETTE[latest.current.theme]);
          bindMapEvents(m, latest);
          mapRef.current = m;
          setReady(true);
        });
        m.on("error", (e) => console.warn("Map error", e.error?.message));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("Basemap failed to load", err);
        setFailed(true);
      });

    return () => {
      controller.abort();
      map?.remove();
      mapRef.current = null;
      setReady(false);
    };
    // bbox is fixed for the lifetime of a context; a new pilot zone remounts the map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Crosshair while picking; Escape cancels picking.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.getCanvas().style.cursor = picking ? "crosshair" : "";
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") latest.current.onCancelPicking();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, picking]);

  // Station markers with hover/focus popovers.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const popup = new Popup({ closeButton: false, closeOnClick: false, offset: 18, className: "br-popup", maxWidth: "240px" });
    const markers = stations.map((station) => {
      const el = stationMarkerElement(station);
      const show = () =>
        popup.setLngLat([station.lon, station.lat]).setDOMContent(stationPopupContent(station)).addTo(map);
      const hide = () => popup.remove();
      el.addEventListener("mouseenter", show);
      el.addEventListener("focus", show);
      el.addEventListener("mouseleave", hide);
      el.addEventListener("blur", hide);
      return new Marker({ element: el, anchor: "bottom" }).setLngLat([station.lon, station.lat]).addTo(map);
    });
    return () => {
      popup.remove();
      markers.forEach((m) => m.remove());
    };
  }, [ready, stations]);

  // Indoor places offered in the panel; picked ones are named. Tapping a pin shows or hides its path.
  const { indoor, selectedIndoor, indoorPaths } = props;
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const markers = indoor.map((place) => {
      const el = indoorMarkerElement(place, selectedIndoor.includes(place.id));
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        latest.current.onIndoorSelect(place.id);
      });
      return new Marker({ element: el, anchor: "center" }).setLngLat(place.coord).addTo(map);
    });
    return () => markers.forEach((m) => m.remove());
  }, [ready, indoor, selectedIndoor]);

  // Night or dawn: recolour the basemap and our lines in place, keeping every layer.
  const { theme } = props;
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    for (const [id, prop, value] of themePaint(map.getStyle().layers, theme)) {
      if (map.getLayer(id)) map.setPaintProperty(id, prop as Parameters<MlMap["setPaintProperty"]>[1], value as Parameters<MlMap["setPaintProperty"]>[2]);
    }
    const c = PALETTE[theme];
    map.setPaintProperty("pilot-mask-fill", "fill-color", c.maskFill);
    map.setPaintProperty("pilot-mask-edge", "line-color", c.maskEdge);
    map.setPaintProperty("indoor-path-casing", "line-color", c.casing);
    map.setPaintProperty("indoor-path-line", "line-color", c.indoorPath);
    map.setPaintProperty("route-alternative", "line-color", c.alternative);
    map.setPaintProperty("route-casing", "line-color", c.casing);
    map.setPaintProperty("route-line", "line-color", ["match", ["get", "role"], "fastest", c.fastest, c.lower]);
    map.setPaintProperty("route-lights", "line-color", c.lights);
  }, [ready, theme]);

  // Paths to picked indoor places, in blue under the main routes.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const source = map.getSource("indoor-paths") as GeoJSONSource | undefined;
    source?.setData({
      type: "FeatureCollection",
      features: indoorPaths.map((p) => ({ type: "Feature", properties: { id: p.id }, geometry: { type: "LineString", coordinates: p.coords } })),
    });
  }, [ready, indoorPaths]);

  // When a new path arrives, keep every picked path and its place in view.
  const pathCount = indoorPaths.length;
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || pathCount === 0) return;
    const coords = indoorPaths.flatMap((p) => p.coords);
    const outside = coords.some((c) => !map.getBounds().contains(c));
    if (!outside) return;
    const [w, s, e, n] = boundsOf(coords.concat((routes ?? []).flatMap((r) => r.geometry.coordinates)));
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: 70, maxZoom: 16, duration: reduce ? 0 : 600 },
    );
    // Only when the number of paths grows or shrinks, not on every slot change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pathCount]);

  // Draggable trip endpoints.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const markers: Marker[] = [];
    const add = (which: Which, endpoint: Endpoint | null) => {
      if (!endpoint) return;
      const element = endpointElement(which, () => latest.current.onEndpointRemove(which), isLoop && which === "start");
      const marker = new Marker({ element, anchor: "left", offset: [-9, 0], draggable: true })
        .setLngLat(endpoint.coord)
        .addTo(map);
      marker.on("dragend", () => {
        const { lng, lat } = marker.getLngLat();
        if (!latest.current.onEndpointDrag(which, [lng, lat])) marker.setLngLat(endpoint.coord);
      });
      markers.push(marker);
    };
    add("start", start);
    if (!isLoop) add("end", end);

    // A label that would run off the right edge moves to the pin's left side.
    const flipLabels = () => {
      const width = map.getContainer().clientWidth;
      for (const marker of markers) {
        const el = marker.getElement();
        const label = el.querySelector<HTMLElement>(".endpoint-label");
        if (!label) continue;
        const pinX = map.project(marker.getLngLat()).x;
        el.toggleAttribute("data-flip", pinX + 15 + label.offsetWidth + LABEL_EDGE_MARGIN > width);
      }
    };
    flipLabels();
    map.on("move", flipLabels);
    map.on("resize", flipLabels);
    return () => {
      map.off("move", flipLabels);
      map.off("resize", flipLabels);
      markers.forEach((m) => m.remove());
    };
  }, [ready, start, end, isLoop]);

  // Route lines follow the slot (roles can change) and the selection.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map
      .getSource<GeoJSONSource>("routes")
      ?.setData(routes ? routeFeatures(routes, option, selectedRouteId) : { type: "FeatureCollection", features: [] });
  }, [ready, routes, option, selectedRouteId]);

  // Route labels, pinned where each route is most distinct from the others.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !routes) return;
    const labelled = routes.map((route) => {
      const role = routeRole(route.route_id, option);
      const selected = route.route_id === selectedRouteId;
      const others = routes.filter((r) => r.route_id !== route.route_id);
      const el = routeLabelElement(route, role, selected, isLoop, () => latest.current.onRouteSelect(route.route_id));
      const marker = new Marker({ element: el, anchor: "bottom", offset: [0, LABEL_OFFSET_Y] })
        .setLngLat(labelAnchor(route, others))
        .addTo(map);
      return { el, marker, priority: (selected ? 10 : 0) + LABEL_PRIORITY[role] };
    });
    const declutter = () => placeLabels(labelled, map.getContainer());
    declutter();
    const raf = requestAnimationFrame(declutter);
    map.on("moveend", declutter);
    map.on("resize", declutter);
    return () => {
      cancelAnimationFrame(raf);
      map.off("moveend", declutter);
      map.off("resize", declutter);
      labelled.forEach(({ marker }) => marker.remove());
    };
  }, [ready, routes, option, selectedRouteId, isLoop]);

  // Frame a new set of routes once.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !routes || routes.length === 0) return;
    const [w, s, e, n] = boundsOf(routes.flatMap((r) => r.geometry.coordinates));
    // Padding scales with the map so routes fit on a phone as well as a monitor.
    const { clientWidth, clientHeight } = map.getContainer();
    const side = Math.round(Math.min(90, clientWidth * 0.1));
    const vertical = Math.round(Math.min(110, clientHeight * 0.14));
    // Start and destination labels sit to the right of their pins: leave room for them.
    const right = Math.round(Math.min(clientWidth * 0.25, side + 120));
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: { top: vertical, bottom: vertical + 24, left: side, right }, maxZoom: 16, duration: 600 },
    );
  }, [ready, routes]);

  // Clearing the trip returns to the whole pilot zone, ready for new points.
  const tripEmpty = isLoop ? !start : !start && !end;
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !tripEmpty) return;
    map.fitBounds(bbox, { padding: { top: 40, bottom: 40, right: 40, left: 40 }, duration: 600 });
    // Runs when the trip becomes empty, not on every bbox identity change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, tripEmpty]);

  if (failed) {
    return (
      <div className="map-fallback" role="status">
        <p className="map-fallback-title">The map could not load.</p>
        <p>Check your connection and reload the page. You can still try the sample trip from the panel.</p>
      </div>
    );
  }

  return (
    <div className="map-frame">
      <div
        ref={containerRef}
        className="route-map"
        role="region"
        aria-label={`Map of the ${pilotName}. Areas outside the pilot zone are dimmed.`}
      />
      {picking && (
        <div className="pick-banner" role="status">
          <span>
            Click the map to set the <strong>{isLoop ? "start & finish point" : picking === "start" ? "start point" : "destination"}</strong>
          </span>
          <button type="button" className="pick-banner-cancel" onClick={props.onCancelPicking}>
            Cancel
          </button>
        </div>
      )}
      {props.airMap && props.airMap.hours.length > 0 && !picking && <AirMapControl data={props.airMap} index={activeAirHour} open={airOpen} onOpen={() => setAirOpen(!airOpen)} onHour={setAirHour} />}
      <MapLegend roles={new Set((routes ?? []).map((r) => routeRole(r.route_id, option)))} isLoop={isLoop} indoor={props.indoor.length > 0} indoorPath={props.indoorPaths.length > 0} />
    </div>
  );
}

/** Pilot mask and the three route layers, placed under the basemap's labels. */
function addOverlayLayers(m: MlMap, bbox: BBox, COLOR: Palette) {
  const firstLabel = m.getStyle().layers.find((l) => l.type === "symbol")?.id;

  m.addSource("pilot-mask", { type: "geojson", data: outsideMask(bbox) });
  m.addLayer({ id: "pilot-mask-fill", type: "fill", source: "pilot-mask", paint: { "fill-color": COLOR.maskFill, "fill-opacity": 0.78 } });
  m.addLayer({ id: "pilot-mask-edge", type: "line", source: "pilot-mask", paint: { "line-color": COLOR.maskEdge, "line-width": 1.25, "line-dasharray": [3, 2] } });

  m.addSource("air-grid", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  m.addLayer({ id: "air-grid-fill", type: "fill", source: "air-grid", paint: {
    "fill-color": ["interpolate", ["linear"], ["get", "pm25"], 0, "#42a5c5", 100, "#f3bc45", 200, "#e86d44", 300, "#a03e8f"],
    "fill-opacity": ["case", ["==", ["get", "quality"], "limited"], 0.28, 0.52],
  } }, firstLabel);

  // Paths to indoor places: a bright dashed blue with a white edge, under the
  // main routes so the trip itself always reads first.
  m.addSource("indoor-paths", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  m.addLayer(
    {
      id: "indoor-path-casing",
      type: "line",
      source: "indoor-paths",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": COLOR.casing, "line-width": 7 },
    },
    firstLabel,
  );
  m.addLayer(
    {
      id: "indoor-path-line",
      type: "line",
      source: "indoor-paths",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": COLOR.indoorPath, "line-width": 4, "line-dasharray": [2, 1.2] },
    },
    firstLabel,
  );

  m.addSource("routes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  m.addLayer(
    {
      id: "route-alternative",
      type: "line",
      source: "routes",
      filter: ["==", ["get", "role"], "alternative"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": COLOR.alternative,
        "line-width": ["case", ["get", "selected"], 4.5, 3],
        "line-dasharray": [1.5, 1.5],
      },
    },
    firstLabel,
  );
  m.addLayer(
    {
      id: "route-casing",
      type: "line",
      source: "routes",
      filter: ["!=", ["get", "role"], "alternative"],
      layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "sort"] },
      paint: { "line-color": COLOR.casing, "line-width": ["case", ["get", "selected"], 11, 8] },
    },
    firstLabel,
  );
  m.addLayer(
    {
      id: "route-line",
      type: "line",
      source: "routes",
      filter: ["!=", ["get", "role"], "alternative"],
      layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "sort"] },
      paint: {
        "line-color": ["match", ["get", "role"], "fastest", COLOR.fastest, COLOR.lower],
        "line-width": ["case", ["get", "selected"], 6.5, 4.5],
      },
    },
    firstLabel,
  );
  // A string of warm fairy lights along the less polluted route: a quiet
  // winter-holiday touch that stays legible (gold on pine, never red or snow).
  // A zero-length dash with round caps draws a dot; gaps are in line widths.
  m.addLayer(
    {
      id: "route-lights",
      type: "line",
      source: "routes",
      filter: ["in", ["get", "role"], ["literal", ["lower", "both"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": COLOR.lights,
        "line-width": ["case", ["get", "selected"], 3.2, 2.4],
        "line-dasharray": [0, 4],
        "line-opacity": ["case", ["get", "selected"], 1, 0.6],
      },
    },
    firstLabel,
  );
  // An invisible wide line on top: an easy click target for thin routes.
  m.addLayer({
    id: "route-hit",
    type: "line",
    source: "routes",
    layout: { "line-cap": "round" },
    paint: { "line-color": "#000", "line-opacity": 0, "line-width": 22 },
  });
}

/** Clicks select a route when one is under the pointer, otherwise they place an endpoint. */
function bindMapEvents(m: MlMap, latest: { current: RouteMapProps }) {
  m.on("mouseenter", "route-hit", () => {
    if (!latest.current.picking) m.getCanvas().style.cursor = "pointer";
  });
  m.on("mouseleave", "route-hit", () => {
    m.getCanvas().style.cursor = latest.current.picking ? "crosshair" : "";
  });
  m.on("click", (e) => {
    const cb = latest.current;
    if (!cb.picking) {
      const id = m.queryRenderedFeatures(e.point, { layers: ["route-hit"] })[0]?.properties?.route_id;
      if (typeof id === "string") {
        cb.onRouteSelect(id);
        return;
      }
    }
    cb.onMapClick([e.lngLat.lng, e.lngLat.lat]);
  });
}

const LEGEND_ROUTES: RouteRole[] = ["both", "fastest", "lower", "alternative"];

/**
 * Explains every mark on the map in words, so colour and shape are never the
 * only cue. Route entries appear only for roles actually drawn right now.
 */
function MapLegend({ roles, isLoop, indoor, indoorPath }: { roles: Set<RouteRole>; isLoop: boolean; indoor: boolean; indoorPath: boolean }) {
  return (
    <section className="map-legend" aria-label="Map legend">
      <ul>
        {LEGEND_ROUTES.filter((role) => roles.has(role)).map((role) => (
          <li key={role}>
            <span className="legend-swatch legend-line" data-role={role} aria-hidden="true" />
            {routeLabel(role, isLoop)}
          </li>
        ))}
        <li>
          <span
            className="legend-swatch legend-station"
            style={{ "--band": pm25Band(212)!.color } as React.CSSProperties}
            aria-hidden="true"
          >
            212
          </span>
          Air station reading
        </li>
        {indoor && (
          <li>
            <span className="legend-swatch legend-indoor" aria-hidden="true">
              <svg viewBox="0 0 20 20" width="14" height="14">
                <g fill="currentColor">
                  <rect x="1" y="7.5" width="2" height="5" rx="1" />
                  <rect x="3.5" y="5" width="3" height="10" rx="1" />
                  <rect x="13.5" y="5" width="3" height="10" rx="1" />
                  <rect x="17" y="7.5" width="2" height="5" rx="1" />
                  <rect x="6" y="9" width="8" height="2" />
                </g>
              </svg>
            </span>
            Indoor place to exercise
          </li>
        )}
        {indoorPath && (
          <li>
            <span className="legend-swatch legend-line" data-role="indoor" aria-hidden="true" />
            Way to an indoor place
          </li>
        )}
        <li>
          <span className="legend-swatch legend-zone" aria-hidden="true" />
          Area we cover
        </li>
      </ul>
    </section>
  );
}
