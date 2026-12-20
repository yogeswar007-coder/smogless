/**
 * "Morning air report": a short spoken bulletin, like a radio weather slot,
 * in English or Hindi. The server writes it from fixed templates filled with
 * our own numbers and Amazon Polly reads it; the words are always shown too,
 * so it works on mute and with a screen reader.
 */
import "./AirBriefing.css";
import { useEffect, useRef, useState } from "react";
import type { BriefingResponse, DataMode } from "../api/types";
import { ApiError, getBriefing } from "../api/client";

type Lang = "en" | "hi";
const LANGS: { lang: Lang; label: string }[] = [
  { lang: "en", label: "English" },
  { lang: "hi", label: "हिन्दी" },
];

type LoadState =
  { status: "idle" | "loading" } | { status: "ready"; data: BriefingResponse } | { status: "error"; message: string };

interface Props {
  dataMode: DataMode;
  replayId?: string;
}

function SpeakerIcon() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <path d="M3 8v4h3l4 3.5v-11L6 8H3z" fill="currentColor" />
      <path
        d="M13 7.2a4 4 0 010 5.6M15.2 5a7 7 0 010 10"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <rect x="5" y="5" width="10" height="10" rx="1.5" fill="currentColor" />
    </svg>
  );
}

export default function AirBriefing({ dataMode, replayId }: Props) {
  const [lang, setLang] = useState<Lang>("en");
  const [load, setLoad] = useState<LoadState>({ status: "idle" });
  const [playing, setPlaying] = useState(false);
  /** Reports already fetched this visit, by language: switching back costs no request. */
  const fetched = useRef(new Map<Lang, BriefingResponse>());
  const audio = useRef<HTMLAudioElement | null>(null);

  const stop = () => {
    audio.current?.pause();
    audio.current = null;
    setPlaying(false);
  };

  // Stop speaking if the card goes away (e.g. a comparison starts).
  useEffect(() => stop, []);

  const play = async () => {
    if (playing) return stop();
    let data = fetched.current.get(lang);
    if (!data) {
      setLoad({ status: "loading" });
      try {
        data = await getBriefing({
          lang,
          data_mode: dataMode,
          ...(replayId ? { replay_id: replayId } : {}),
        });
      } catch (err) {
        setLoad({
          status: "error",
          message: err instanceof ApiError ? err.message : "The air report couldn't be loaded.",
        });
        return;
      }
      fetched.current.set(lang, data);
    }
    setLoad({ status: "ready", data });
    if (!data.audio_mp3_base64) return; // no voice right now: the words below still give the report
    const sound = new Audio(`data:audio/mpeg;base64,${data.audio_mp3_base64}`);
    sound.onended = () => setPlaying(false);
    audio.current = sound;
    setPlaying(true);
    sound.play().catch(() => setPlaying(false));
  };

  const chooseLang = (next: Lang) => {
    if (next === lang) return;
    stop();
    setLang(next);
    const known = fetched.current.get(next);
    setLoad(known ? { status: "ready", data: known } : { status: "idle" });
  };

  const report = load.status === "ready" && load.data.language === lang ? load.data : null;

  return (
    // A section of the "Today's air" drawer.
    <section className="drawer-section briefing" aria-labelledby="briefing-heading">
      <h3 id="briefing-heading" className="drawer-section-title">
        Listen to today&rsquo;s air
      </h3>
      <div className="briefing-body">
        <p className="drawer-section-lede">
          Half a minute on how the air is and the cleanest time to head out, in English or हिन्दी.
        </p>
        <div className="briefing-controls">
          <div className="mode-options briefing-langs" role="radiogroup" aria-label="Report language">
            {LANGS.map((l) => (
              <label key={l.lang} className="mode-option">
                <input
                  type="radio"
                  name="briefing-lang"
                  value={l.lang}
                  checked={lang === l.lang}
                  onChange={() => chooseLang(l.lang)}
                />
                <span lang={l.lang}>{l.label}</span>
              </label>
            ))}
          </div>
          <button
            type="button"
            className="button button-secondary briefing-play"
            onClick={play}
            disabled={load.status === "loading"}
            aria-busy={load.status === "loading"}
          >
            {playing ? <StopIcon /> : <SpeakerIcon />}
            {load.status === "loading"
              ? "Getting the report…"
              : playing
                ? "Stop"
                : report?.audio_mp3_base64
                  ? "Play again"
                  : "Play the report"}
          </button>
        </div>
        {load.status === "error" && (
          <p className="briefing-error" role="alert">
            {load.message}
          </p>
        )}
        {report && (
          <>
            <p className="briefing-text" lang={lang} aria-live="polite">
              {report.text.replace(/BreathRoute/gi, "Smogless").replace(/ब्रेथरूट/g, "स्मॉगलेस")}
            </p>
            <p className="briefing-credit">
              {report.voice ? `Read by ${report.voice}. ` : "Audio isn't available right now, so here are the words. "}
              Numbers from OpenAQ stations and the CAMS forecast.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
