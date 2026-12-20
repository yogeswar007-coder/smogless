import { useEffect, useState } from "react";
import type { AirMap } from "../api/types";
import { formatDateIST, formatTimeIST } from "../lib/format";
import type { FeatureCollection, Polygon } from "geojson";

export function airFeatures(data: AirMap, index: number): FeatureCollection<Polygon> {
  const factor = data.hours[index]?.factor;
  return {
    type: "FeatureCollection",
    features:
      factor == null
        ? []
        : data.cells.flatMap((cell) => {
            if (cell.pm25_ug_m3 == null || cell.quality === "unavailable") return [];
            const [w, s, e, n] = cell.bounds;
            return [
              {
                type: "Feature" as const,
                properties: { pm25: cell.pm25_ug_m3 * factor, quality: cell.quality },
                geometry: {
                  type: "Polygon" as const,
                  coordinates: [
                    [
                      [w, s],
                      [e, s],
                      [e, n],
                      [w, n],
                      [w, s],
                    ],
                  ],
                },
              },
            ];
          }),
  };
}

function LayersIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <path
        d="M10 3L2.5 7l7.5 4 7.5-4L10 3zM2.5 10.5l7.5 4 7.5-4M2.5 14l7.5 4 7.5-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <path d="M4.5 2.8l9 5.2-9 5.2V2.8z" fill="currentColor" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <rect x="3.5" y="3" width="3.2" height="10" rx="0.8" fill="currentColor" />
      <rect x="9.3" y="3" width="3.2" height="10" rx="0.8" fill="currentColor" />
    </svg>
  );
}

export default function AirMapControl({
  data,
  index,
  open,
  onOpen,
  onHour,
}: {
  data: AirMap;
  index: number;
  open: boolean;
  onOpen: () => void;
  onHour: (index: number) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const total = data.hours.length;

  useEffect(() => {
    if (!open) setPlaying(false);
  }, [open]);

  useEffect(() => {
    if (!playing || total <= 1) return;
    const id = window.setInterval(() => {
      onHour((index + 1) % total);
    }, 650);
    return () => window.clearInterval(id);
  }, [playing, index, total, onHour]);

  const hour = data.hours[index];
  const supported = data.cells.filter((cell) => cell.pm25_ug_m3 !== null && cell.quality !== "unavailable");
  const mean = supported.length ? supported.reduce((sum, cell) => sum + cell.pm25_ug_m3!, 0) / supported.length : null;
  const values = data.hours.map((h) => (h.factor === null || mean === null ? null : mean * h.factor));
  const max = Math.max(1, ...values.map((value) => value ?? 0));
  const currentVal = values[index];
  const mid = Math.floor((total - 1) / 2);

  const step = (delta: number) => {
    setPlaying(false);
    onHour((index + delta + total) % total);
  };

  return (
    <>
      <button
        type="button"
        className="air-map-toggle"
        data-active={open ? "true" : undefined}
        aria-expanded={open}
        onClick={onOpen}
      >
        <LayersIcon />
        <span>{open ? "Hide air map" : "Air map"}</span>
        {open && <span className="air-map-live-dot" aria-hidden="true" />}
      </button>

      {open && hour && (
        <section className="air-map-panel" aria-label="Delhi Smog Clock">
          <div className="air-map-top">
            <div className="air-map-transport">
              <button
                type="button"
                className="air-map-play"
                aria-label={playing ? "Pause smog forecast" : "Play smog forecast"}
                title={playing ? "Pause" : "Play hourly forecast"}
                onClick={() => setPlaying((p) => !p)}
              >
                {playing ? <PauseIcon /> : <PlayIcon />}
              </button>
              <button
                type="button"
                className="air-map-step"
                aria-label="Previous hour"
                title="Previous hour"
                onClick={() => step(-1)}
              >
                ‹
              </button>
              <button
                type="button"
                className="air-map-step"
                aria-label="Next hour"
                title="Next hour"
                onClick={() => step(1)}
              >
                ›
              </button>
            </div>

            <div className="air-map-meta">
              <strong className="air-map-title">Delhi Smog Clock</strong>
              <span className="air-map-time">
                {formatDateIST(hour.time_utc)} · {formatTimeIST(hour.time_utc)} IST
              </span>
            </div>

            <div className="air-map-reading">
              <span className="air-map-value">
                {currentVal == null ? "—" : `${Math.round(currentVal)} µg/m³`}
              </span>
              <button
                type="button"
                className="air-map-info-btn"
                aria-expanded={showInfo}
                aria-label="About the air map"
                title="About these estimates"
                onClick={() => setShowInfo((s) => !s)}
              >
                ?
              </button>
            </div>
          </div>

          <div className="air-map-scrubber">
            <div className="air-map-bars" role="presentation">
              {values.map((value, i) => (
                <button
                  key={data.hours[i]!.time_utc}
                  type="button"
                  tabIndex={-1}
                  className="air-map-bar"
                  data-selected={i === index}
                  title={`${formatDateIST(data.hours[i]!.time_utc)} ${formatTimeIST(data.hours[i]!.time_utc)} IST${value != null ? ` · ${Math.round(value)} µg/m³` : ""}`}
                  style={{ height: `${value === null ? 0 : Math.max(8, (100 * value) / max)}%` }}
                  onClick={() => {
                    setPlaying(false);
                    onHour(i);
                  }}
                />
              ))}
            </div>
            <input
              aria-label="Forecast hour"
              type="range"
              min={0}
              max={total - 1}
              value={index}
              onChange={(event) => {
                setPlaying(false);
                onHour(Number(event.target.value));
              }}
            />
            <div className="air-map-ticks" aria-hidden="true">
              <span>{formatTimeIST(data.hours[0]!.time_utc)}</span>
              {total > 2 && <span>{formatDateIST(data.hours[mid]!.time_utc)} {formatTimeIST(data.hours[mid]!.time_utc)}</span>}
              <span>{formatTimeIST(data.hours[total - 1]!.time_utc)}</span>
            </div>
          </div>

          <div className="air-map-foot">
            <div className="air-map-scale">
              <span>0</span>
              <span>100</span>
              <span>200</span>
              <span>300+ µg/m³</span>
            </div>
            <span className="air-map-hint">{playing ? "Playing hourly forecast…" : "Press Play or drag to scrub"}</span>
          </div>

          {showInfo && (
            <p className="air-map-details">
              {supported.length}/{data.cells.length} cells supported (fainter cells have limited station coverage; blank cells are unavailable). Modelled background PM2.5 across ~800 m cells using CAMS forecasts; street-level accuracy is unverified.
            </p>
          )}
        </section>
      )}
    </>
  );
}
