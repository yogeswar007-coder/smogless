import { useRef, useState, type ReactNode } from "react";
import type { CompareResponse, ContextResponse, RouteScore } from "../api/types";
import { formatDateIST, formatTimeIST } from "../lib/format";
import { formatDose, formatSitting, sittingMinutes } from "../lib/exposure";
import { formatMinutes } from "../lib/compare";
import { schoolDeadlineUtc } from "../lib/tripDate";
import AirBriefing from "./AirBriefing";
import "./RunningCompanion.css";

type Question = "plan" | "best" | "later" | "outlook" | "trust";
type IconName = Question | "run" | "close" | "loop" | "arrow";

function CompanionIcon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    run: <><circle cx="16" cy="4.5" r="2"/><path d="m11 21 3-6-4-3 2-4 4 4h4M4 15h5l2-4M14 15l4 3 2 3"/></>,
    plan: <><circle cx="6" cy="5" r="2"/><circle cx="18" cy="19" r="2"/><path d="M8 5h8a4 4 0 0 1 0 8H8a3 3 0 0 0 0 6h8"/></>,
    best: <><path d="M3 7h18M6 12h12M9 17h6"/><path d="m10 20 2 2 2-2"/></>,
    later: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2M20 4v5h-5"/></>,
    outlook: <><path d="M3 7h12a3 3 0 1 0-3-3M3 12h16a2.5 2.5 0 1 1-2.5 2.5M3 17h8a3 3 0 1 1-3 3"/></>,
    trust: <><path d="M12 3 4 6v6c0 4 4 7 8 9 4-2 8-5 8-9V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></>,
    close: <path d="m6 6 12 12M6 18 18 6"/>,
    loop: <><path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5"/><path d="M4 16v5h5"/></>,
    arrow: <path d="M4 12h15m-6-6 6 6-6 6"/>,
  };
  return <svg className="companion-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
const QUESTIONS: { id: Question; title: string }[] = [
  { id: "plan", title: "My plan" }, { id: "best", title: "Lowest dose" },
  { id: "later", title: "Leave later" }, { id: "outlook", title: "Air outlook" }, { id: "trust", title: "Accuracy" },
];

interface Choice { slot: number; score: RouteScore; duration: number }

export function companionChoices(
  data: CompareResponse,
  selectedSlot: number,
  selectedRouteId: string | null,
  schoolStart: string | null = null,
) {
  const firstDep = data.options[0]?.departure_utc;
  const schoolDeadlineMs = schoolStart && firstDep ? schoolDeadlineUtc(firstDep, schoolStart) : null;
  const choices: Choice[] = data.options.flatMap((option, slot) => option.scores.flatMap((score) => {
    const route = data.routes.find((r) => r.route_id === score.route_id);
    if (!route || score.dose_ug == null || !Number.isFinite(score.dose_ug) || score.dose_ug < 0 || score.quality === "unavailable") {
      return [];
    }
    if (schoolDeadlineMs !== null && Date.parse(option.departure_utc) + route.duration_s * 1000 > schoolDeadlineMs) {
      return [];
    }
    return [{ slot, score, duration: route.duration_s }];
  }));
  const ordered = [...choices].sort((a, b) => a.score.dose_ug! - b.score.dose_ug! || a.duration - b.duration || b.slot - a.slot || a.score.route_id.localeCompare(b.score.route_id));
  const current = choices.find((c) => c.slot === selectedSlot && c.score.route_id === selectedRouteId) ?? null;
  const later = current ? choices.find((c) => c.slot > selectedSlot && c.score.route_id === current.score.route_id) ?? null : null;
  return { current, best: ordered[0] ?? null, worst: ordered.at(-1) ?? null, later };
}

export function relativeExposure(dose: number, low: number, high: number): number | null {
  return high - low < 0.05 ? null : Math.max(0, Math.min(100, 100 * (dose - low) / (high - low)));
}

interface Props {
  context: ContextResponse;
  data: CompareResponse | null;
  slot: number;
  selectedRouteId: string | null;
  schoolStart?: string | null;
  canPlay: boolean;
  canMystery: boolean;
  onMystery: (distanceM: number) => void;
  onApply: (slot: number, routeId: string) => void;
}

export default function RunningCompanion(props: Props) {
  const { context, data, slot, selectedRouteId } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState<Question>("plan");
  const [voiceOpen, setVoiceOpen] = useState(false);
  const choices = data ? companionChoices(data, slot, selectedRouteId, props.schoolStart ?? null) : null;
  const choice = question === "best" ? choices?.best : question === "later" ? choices?.later : choices?.current;
  const departure = choice && data ? data.options[choice.slot]?.departure_utc : null;
  const arrival = departure && choice ? new Date(Date.parse(departure) + choice.duration * 1000).toISOString() : null;
  const currentDose = choices?.current?.score.dose_ug;
  const delta = currentDose != null && choice?.score.dose_ug != null ? currentDose - choice.score.dose_ug : null;
  const minimum = choices?.best?.score.dose_ug;
  const maximum = choices?.worst?.score.dose_ug;
  const position = choice?.score.dose_ug != null && minimum != null && maximum != null ? relativeExposure(choice.score.dose_ug, minimum, maximum) : null;
  const rate = data?.assumptions.breathing_rate_l_min;
  const sitting = choice && choice.score.dose_ug! > 0 && rate && Number.isFinite(rate) && rate > 0
    ? formatSitting(sittingMinutes(choice.duration / 60, rate)) : null;
  const airMap = context.air_map;
  const supported = airMap?.cells.filter((cell) => cell.pm25_ug_m3 !== null && cell.quality !== "unavailable") ?? [];
  const referenceMean = supported.length ? supported.reduce((sum, cell) => sum + cell.pm25_ug_m3!, 0) / supported.length : null;
  const now = Date.now();
  const outlook = airMap?.hours.filter((hour) => hour.factor !== null && Date.parse(hour.time_utc) >= now && Date.parse(hour.time_utc) <= now + 86_400_000)
    .sort((a, b) => a.factor! - b.factor!)[0];
  const show = () => { setOpen(true); dialog.current?.showModal(); };

  return <>
    <button className="side-tool-card companion-launch" type="button" onClick={show}>
      <span className="side-tool-icon side-tool-icon-accent" aria-hidden="true">
        <CompanionIcon name="run" />
      </span>
      <span className="side-tool-copy">
        <span className="side-tool-title">Running companion</span>
        <span className="side-tool-sub">Route Q&amp;A, voice report &amp; mystery loops</span>
      </span>
    </button>
    <dialog className="companion-drawer" ref={dialog} aria-labelledby="companion-title" onClose={() => { setOpen(false); setVoiceOpen(false); }}
      onClick={(event) => { if (event.currentTarget === event.target) dialog.current?.close(); }}>
      {open && <div className="companion-body">
        <header className="companion-head"><span className="companion-avatar"><CompanionIcon name="run" /></span><div><h2 id="companion-title">Running companion</h2><p>{context.data_mode === "live" ? "Live air estimates" : context.data_mode === "recorded" ? "Recorded replay" : "Synthetic demo"}</p></div>
          <button type="button" className="companion-close" aria-label="Close running companion" onClick={() => dialog.current?.close()}><CompanionIcon name="close" /></button></header>
        <section className="companion-answer" aria-live="polite">
          {question === "trust" ? <>
            <h3>About these estimates</h3>
            <p>{context.stations.length} station readings inform the current context. Sparse stations, regional forecasts and assumed breathing rates contribute uncertainty.</p>
            {context.validation?.mae_ug_m3 != null && <p>Historical station-holdout MAE: {context.validation.mae_ug_m3.toFixed(2)} µg/m³ over {context.validation.sample_count} predictions.</p>}
            {context.forecast_scorecard && <p>Historical temporal forecast MAE: {context.forecast_scorecard.mae_ug_m3.toFixed(2)} µg/m³ over {context.forecast_scorecard.sample_count} station-hours.</p>}
            <p>Street-level inhaled-dose accuracy remains unvalidated.</p>
          </> : question === "outlook" ? <>
            <h3>Next 24 hours</h3>
            {referenceMean !== null && outlook ? <p>Among the available forecast hours, the lowest estimated pilot-area mean is <strong>{Math.round(referenceMean * outlook.factor!)} µg/m³</strong> at {formatTimeIST(outlook.time_utc)} IST on {formatDateIST(outlook.time_utc)}. Explore the Air map for the full timeline.</p> : <p>No upcoming modelled air-map values are available.</p>}
            <p>Regional background estimate across {supported.length} supported grid cells. Actual route exposure also depends on travel time and breathing rate.</p>
          </> : choice && departure && arrival ? <>
            <h3>{question === "best" ? "Lowest estimated exposure" : question === "later" ? "Next departure, same route" : "Your selected trip"}</h3>
            <div className="companion-time"><div><span>Leave · {formatDateIST(departure)}</span><strong>{formatTimeIST(departure)}</strong></div><CompanionIcon name="arrow" /><div><span>Arrive approximately</span><strong>{formatTimeIST(arrival)}</strong></div></div>
            <p className="companion-trip-meta">{formatMinutes(choice.duration)} · IST{formatDateIST(arrival) !== formatDateIST(departure) ? ` · arrives ${formatDateIST(arrival)}` : ""}</p>
            <div className="companion-dose">
              <div className="companion-dose-top"><span>Estimated exposure</span><strong>{formatDose(choice.score.dose_ug!)}</strong></div>
              {position !== null ? <>
                <div className="companion-meter" role="meter" aria-label="Relative exposure among scored trip options" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(position)}><span /><span /><span /><i style={{ left: `${position}%` }} /></div>
                <div className="companion-meter-labels"><span>Lower · {formatDose(minimum!)}</span><span>Higher · {formatDose(maximum!)}</span></div>
                <p className="companion-scale-caption">Compared with your scored trip options</p>
              </> : <p className="companion-scale-caption">No meaningful range among available estimates.</p>}
              {sitting && <p className="companion-equivalent">About {sitting} sitting outside in the same air.</p>}
              <details className="companion-explanation"><summary>What does this mean?</summary><p>Micrograms of PM2.5 estimated to be breathed in during your trip. The colours compare your available trip options. Health effects depend on many factors beyond estimated dose. The sitting comparison uses an assumed 8 L/min at rest.</p></details>
            </div>
            {question !== "plan" && delta !== null && <p>{Math.abs(delta) < 0.05 ? "Approximately the same estimated dose as your current selection." : `${formatDose(Math.abs(delta))} ${delta > 0 ? "less" : "more"} estimated PM2.5 than your current selection.`}</p>}
            {choice.score.quality === "limited" && <p className="companion-note"><CompanionIcon name="trust" /> Limited station coverage · approximate estimate</p>}
            {question !== "plan" && <><p>Check your arrival deadline before using this option.</p><button type="button" className="button button-secondary" onClick={() => { props.onApply(choice.slot, choice.score.route_id); dialog.current?.close(); }}>Use this option</button></>}
          </> : <p>{!data ? "Compare a trip first to get a recommendation based on your routes and departure times." : "No usable estimate is available for that question in this comparison window."}</p>}
        </section>
        <div className="companion-questions" role="group" aria-label="Ask about your trip">
          {QUESTIONS.map((q) => <button key={q.id} className="button button-secondary" type="button" aria-pressed={question === q.id} onClick={() => setQuestion(q.id)}><CompanionIcon name={q.id} /><span>{q.title}</span></button>)}
        </div>
        {props.canMystery && <div className="companion-questions">
          {[3000, 5000].map((distance) => <button key={distance} type="button" className="button button-secondary companion-mystery" onClick={() => { dialog.current?.close(); props.onMystery(distance); }}><CompanionIcon name="loop" /><span>Mystery run · {distance / 1000} km</span></button>)}
        </div>}
        {props.canPlay && <details className="companion-voice" onToggle={(event) => setVoiceOpen(event.currentTarget.open)}><summary>Listen to air report · English / हिन्दी</summary>{voiceOpen && <AirBriefing dataMode={context.data_mode} replayId={context.replay?.replay_id} />}</details>}
      </div>}
    </dialog>
  </>;
}
