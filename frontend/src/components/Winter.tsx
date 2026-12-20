/**
 * The winter layer: decoration only, never data. Everything here is
 * aria-hidden, ignores the pointer, and can be switched off.
 *
 * - Snowfall: a canvas of falling flakes over the whole app (still flakes
 *   when the system asks for reduced motion).
 * - Lights: a string of Christmas lights hanging under the header.
 * - WinterScene: a snowy Delhi night at the foot of the panel: a snowman
 *   in a pollution mask, decorated pines, India Gate in the haze.
 * - Frost: a thin frosted rim around the map's edge.
 * - SnowmanBuilding: a snowman stacking itself while routes load.
 */
import "./Winter.css";
import { useEffect, useRef, useState } from "react";
import type { Theme } from "../lib/basemap";

const SNOW_KEY = "breathroute-snow";

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** Snow on or off, remembered on this device. On by default. */
export function useSnowSetting(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return window.localStorage.getItem(SNOW_KEY) !== "off";
    } catch {
      return true;
    }
  });
  function set(next: boolean) {
    setOn(next);
    try {
      window.localStorage.setItem(SNOW_KEY, next ? "on" : "off");
    } catch {
      // Private mode: the choice just isn't remembered.
    }
  }
  return [on, set];
}

/** Small deterministic random numbers, so the drawings are the same on every load. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Night or dawn
// ---------------------------------------------------------------------------

const THEME_KEY = "breathroute-theme";

/** Night (default) or dawn, the light look, remembered on this device. */
export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return window.localStorage.getItem(THEME_KEY) === "dawn" ? "dawn" : "night";
    } catch {
      return "night";
    }
  });
  // On the page root too, so the body's text colour and background follow.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  function set(next: Theme) {
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // Private mode: the choice just isn't remembered.
    }
  }
  return [theme, set];
}

/** The header switch between a December night and a frosty dawn. */
export function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (t: Theme) => void }) {
  const night = theme === "night";
  return (
    <button
      type="button"
      className="snow-toggle theme-toggle"
      aria-pressed={night}
      title={night ? "Switch to dawn" : "Switch to night"}
      onClick={() => onChange(night ? "dawn" : "night")}
    >
      {night ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4.2" />
          <path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8" />
        </svg>
      )}
      <span className="visually-hidden">Night theme</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Snowfall
// ---------------------------------------------------------------------------

interface Flake {
  x: number;
  y: number;
  r: number;
  speed: number;
  sway: number;
  phase: number;
  alpha: number;
}

export function Snowfall() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const still = prefersReducedMotion();
    const rand = Math.random;
    let flakes: Flake[] = [];
    let w = 0;
    let h = 0;
    let frame = 0;

    const make = (y: number): Flake => {
      const r = 1 + rand() ** 2 * 3; // mostly small, a few big ones
      return { x: rand() * w, y, r, speed: 0.25 + r * 0.22, sway: 0.3 + rand() * 0.9, phase: rand() * Math.PI * 2, alpha: 0.55 + rand() * 0.45 };
    };

    // The snow fills its container (the map), not the whole window.
    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const box = el!.parentElement!.getBoundingClientRect();
      w = Math.max(1, Math.round(box.width));
      h = Math.max(1, Math.round(box.height));
      el!.width = Math.round(w * dpr);
      el!.height = Math.round(h * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.min(200, Math.round((w * h) / 8000));
      flakes = Array.from({ length: count }, () => make(rand() * h));
    }

    function draw() {
      ctx!.clearRect(0, 0, w, h);
      for (const f of flakes) {
        // A soft cool shadow first, so white flakes still show on the white map and panel.
        ctx!.beginPath();
        ctx!.arc(f.x + 0.4, f.y + 0.6, f.r * 1.7, 0, Math.PI * 2);
        ctx!.fillStyle = `rgba(70,92,124,${0.13 * f.alpha})`;
        ctx!.fill();
        ctx!.beginPath();
        ctx!.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx!.fillStyle = `rgba(255,255,255,${f.alpha})`;
        ctx!.fill();
      }
    }

    function step(t: number) {
      for (const f of flakes) {
        f.y += f.speed;
        f.x += Math.sin(t / 1800 + f.phase) * f.sway * 0.35;
        if (f.y - f.r > h) Object.assign(f, make(-4));
        if (f.x < -4) f.x = w + 4;
        if (f.x > w + 4) f.x = -4;
      }
      draw();
      frame = requestAnimationFrame(step);
    }

    resize();
    if (still) draw();
    else frame = requestAnimationFrame(step);

    const onResize = () => {
      resize();
      if (still) draw();
    };
    // Don't spend the battery on a hidden tab.
    const onVisibility = () => {
      cancelAnimationFrame(frame);
      if (!document.hidden && !still) frame = requestAnimationFrame(step);
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(el.parentElement!);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <canvas ref={canvas} className="snowfall" aria-hidden="true" />;
}

/** The header switch for the snowfall. */
export function SnowToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      className="snow-toggle"
      aria-pressed={on}
      title={on ? "Stop the snow" : "Let it snow"}
      onClick={() => onChange(!on)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7M9 4l3 2 3-2M9 20l3-2 3 2M4 10.5l3.4-.5-1.3-3.2M20 13.5l-3.4.5 1.3 3.2M4 13.5l3.4.5-1.3 3.2M20 10.5l-3.4-.5 1.3-3.2" />
      </svg>
      <span className="visually-hidden">Snowfall</span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Christmas lights under the header
// ---------------------------------------------------------------------------

const BULB_COLORS = ["#e5483f", "#f4b740", "#36a971", "#4a86e8"];

export function Lights() {
  // Enough loops for a wide screen; the overflow is clipped.
  const loops = 34;
  return (
    <div className="lights" aria-hidden="true">
      {Array.from({ length: loops }, (_, i) => (
        <svg key={i} className="lights-loop" viewBox="0 0 84 24" width="84" height="24">
          <path className="lights-wire" d="M0 1.5 Q42 17 84 1.5" />
          {[22, 62].map((x, j) => {
            const n = i * 2 + j;
            // Where the wire is at x: quadratic from (0,1.5) through (42,17) to (84,1.5).
            const s = x / 84;
            const y = (1 - s) ** 2 * 1.5 + 2 * (1 - s) * s * 17 + s * s * 1.5;
            const color = BULB_COLORS[n % BULB_COLORS.length];
            return (
              <g key={x} transform={`translate(${x} ${y}) rotate(${j === 0 ? -14 : 14})`}>
                <circle className="lights-glow" r="6.5" fill={color} style={{ animationDelay: `${(n * 0.37) % 2.4}s` }} />
                <rect x="-1.6" y="-1" width="3.2" height="2.6" rx="0.6" fill="#33404f" />
                <ellipse cx="0" cy="4.6" rx="2.4" ry="3.6" fill={color} />
                <ellipse cx="-0.8" cy="3.6" rx="0.6" ry="1.2" fill="#fff" opacity="0.55" />
              </g>
            );
          })}
        </svg>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Scene: a snowy Delhi night, foot of the panel
// ---------------------------------------------------------------------------

/** A decorated pine: three snowy tiers, baubles, a star. `x` is the trunk, `base` the ground. */
function Pine({ x, base, size, seed }: { x: number; base: number; size: number; seed: number }) {
  const rand = seeded(seed);
  const h = 100 * size;
  const w = 64 * size;
  const tiers = [0, 1, 2].map((i) => {
    const top = base - h + i * h * 0.24;
    const bottom = base - h * 0.12 - (2 - i) * h * 0.2;
    const half = w * (0.32 + i * 0.17);
    return { top, bottom, half };
  });
  const baubles = Array.from({ length: Math.round(7 * size) + 2 }, (_, k) => {
    const t = tiers[k % 3]!;
    const along = 0.35 + rand() * 0.6;
    const y = t.top + (t.bottom - t.top) * along;
    const spread = t.half * along * 0.85;
    return { cx: x + (rand() * 2 - 1) * spread, cy: y, color: BULB_COLORS[k % BULB_COLORS.length]!, delay: rand() * 2.4 };
  });
  return (
    <g>
      <rect x={x - 3.5 * size} y={base - h * 0.14} width={7 * size} height={h * 0.14} fill="#6b4a33" />
      {tiers.map((t, i) => (
        <g key={i}>
          <path d={`M${x} ${t.top} L${x + t.half} ${t.bottom} Q${x} ${t.bottom + 6 * size} ${x - t.half} ${t.bottom} Z`} fill={i === 1 ? "#2b5a45" : "#2f6550"} />
          {/* Snow resting on the tier's lower edge */}
          <path
            d={`M${x - t.half + 2} ${t.bottom - 1} Q${x} ${t.bottom + 5 * size} ${x + t.half - 2} ${t.bottom - 1} Q${x + t.half * 0.5} ${t.bottom - 4 * size} ${x} ${t.bottom - 2 * size} Q${x - t.half * 0.5} ${t.bottom - 4 * size} ${x - t.half + 2} ${t.bottom - 1} Z`}
            fill="#fff"
          />
        </g>
      ))}
      {baubles.map((b, k) => (
        <circle key={k} className="scene-twinkle" cx={b.cx} cy={b.cy} r={2.6 * size + 0.6} fill={b.color} style={{ animationDelay: `${b.delay}s` }} />
      ))}
      <path
        className="scene-star"
        transform={`translate(${x} ${base - h - 2}) scale(${size})`}
        d="M0 -8 L2.4 -2.5 L8 -2.5 L3.5 1 L5.2 7 L0 3.4 L-5.2 7 L-3.5 1 L-8 -2.5 L-2.4 -2.5 Z"
        fill="#f2b63b"
      />
    </g>
  );
}

export function WinterScene() {
  const ground = 160;
  return (
    <div className="winter-scene" aria-hidden="true">
      <svg viewBox="0 0 600 190" preserveAspectRatio="xMidYMax meet">
        <defs>
          <linearGradient id="smog" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#dde3ea" stopOpacity="0" />
            <stop offset="0.45" stopColor="#dde3ea" stopOpacity="0.7" />
            <stop offset="1" stopColor="#d6dde5" stopOpacity="0.9" />
          </linearGradient>
          <radialGradient id="lamp-glow">
            <stop offset="0" stopColor="#ffd27a" stopOpacity="0.75" />
            <stop offset="1" stopColor="#ffd27a" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* The smog: a pale band the far things sit in */}
        <rect x="0" y="40" width="600" height="125" fill="url(#smog)" />

        {/* India Gate, faint in the haze */}
        <g fill="#c6cfd9">
          <path
            fillRule="evenodd"
            d="M392 62 H468 V160 H392 Z M414 160 V108 A16 16 0 0 1 446 108 V160 Z"
          />
          <rect x="386" y="56" width="88" height="8" />
          <rect x="396" y="42" width="68" height="14" />
          <rect x="410" y="34" width="40" height="8" />
          <path d="M416 34 Q430 24 444 34 Z" />
        </g>

        {/* A street lamp, glowing through the fog */}
        <circle cx="540" cy="78" r="30" fill="url(#lamp-glow)" />
        <path d="M540 160 V80 M540 80 h-8" stroke="#55606e" strokeWidth="3" fill="none" />
        <path d="M528 78 h10 l-2 6 h-6 Z" fill="#55606e" />
        <circle cx="533" cy="86" r="3" fill="#ffe1a0" />

        {/* Snow on the ground */}
        <path d="M0 150 Q60 138 130 148 T270 146 T420 150 T600 144 V190 H0 Z" fill="#ffffff" />
        <path d="M0 150 Q60 138 130 148 T270 146 T420 150 T600 144" fill="none" stroke="#d3dce6" strokeWidth="1.5" />

        <Pine x={62} base={ground} size={1.15} seed={3} />
        <Pine x={128} base={ground - 4} size={0.75} seed={11} />
        <Pine x={584} base={ground - 6} size={0.85} seed={23} />

        {/* Presents under the big tree */}
        <g>
          <rect x="88" y="143" width="16" height="14" rx="1.5" fill="#d8443b" />
          <rect x="95" y="143" width="3" height="14" fill="#f4d27a" />
          <rect x="104" y="148" width="12" height="9" rx="1.5" fill="#2f8f78" />
          <rect x="109" y="148" width="2.5" height="9" fill="#f4d27a" />
        </g>

        {/* The snowman, masked against the smog */}
        <g className="snowman">
          <ellipse cx="262" cy="159" rx="40" ry="5" fill="#dfe6ee" />
          <path d="M236 98 L208 78 M214 82 L206 86 M290 98 L316 84 M310 87 L320 80" stroke="#6b4a33" strokeWidth="2.5" strokeLinecap="round" fill="none" />
          <circle cx="262" cy="128" r="32" fill="#fff" stroke="#c3cfdb" strokeWidth="1.5" />
          <circle cx="262" cy="88" r="23" fill="#fff" stroke="#c3cfdb" strokeWidth="1.5" />
          <circle cx="262" cy="55" r="17" fill="#fff" stroke="#c3cfdb" strokeWidth="1.5" />
          {/* Coal buttons */}
          <circle cx="262" cy="82" r="2.4" fill="#2b3440" />
          <circle cx="262" cy="92" r="2.4" fill="#2b3440" />
          <circle cx="262" cy="118" r="2.6" fill="#2b3440" />
          {/* Scarf */}
          <path d="M244 68 Q262 76 280 68 L281 74 Q262 82 243 74 Z" fill="#d8443b" />
          <path d="M270 74 L274 96 L282 94 L277 73 Z" fill="#d8443b" />
          <path d="M272 82 L279 81 M273 88 L280 87" stroke="#f4d27a" strokeWidth="1.6" />
          {/* Eyes */}
          <circle cx="256" cy="50" r="2" fill="#2b3440" />
          <circle cx="268" cy="50" r="2" fill="#2b3440" />
          {/* N95 mask, straps to the back of the head */}
          <path d="M248 56 L246 52 M276 56 L278 52" stroke="#9fb2c6" strokeWidth="1.2" />
          <path d="M249 55 Q262 52 275 55 L273 63 Q262 68 251 63 Z" fill="#eaf2fa" stroke="#9fb2c6" strokeWidth="1.2" />
          <path d="M252 59 H272" stroke="#c4d3e2" strokeWidth="1" />
          {/* The carrot pokes through anyway */}
          <path d="M272 58 L288 60 L272 61.5 Z" fill="#e8833a" />
          {/* Bobble hat */}
          <path d="M247 42 Q247 25 262 25 Q277 25 277 42 Z" fill="#d8443b" />
          <rect x="245" y="39" width="34" height="6" rx="3" fill="#fff" />
          <circle cx="262" cy="24" r="4.5" fill="#fff" />
        </g>
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Frost: a thin rim at the map's edge, like a cold window. It never reaches
// into the map, so no road, label or station badge is covered.
// ---------------------------------------------------------------------------

export function Frost() {
  return <div className="frost" aria-hidden="true" />;
}

// ---------------------------------------------------------------------------
// Loading: a snowman stacks itself
// ---------------------------------------------------------------------------

export function SnowmanBuilding() {
  return (
    <svg className="snowman-building" viewBox="0 0 48 64" aria-hidden="true">
      <ellipse cx="24" cy="61" rx="16" ry="2.5" fill="#dfe6ee" />
      <circle className="sb-1" cx="24" cy="48" r="12" />
      <circle className="sb-2" cx="24" cy="29" r="9" />
      <g className="sb-3">
        <circle cx="24" cy="15" r="7" />
        <path d="M24 15.5 L31 16.5 L24 17.5 Z" fill="#e8833a" stroke="none" />
        <circle cx="21.5" cy="13" r="1" fill="#2b3440" stroke="none" />
        <circle cx="26" cy="13" r="1" fill="#2b3440" stroke="none" />
      </g>
    </svg>
  );
}
