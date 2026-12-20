import { useRef, useState } from "react";
import type { CompareResponse, ContextResponse, RouteScore } from "../api/types";
import { formatDateIST, formatTimeIST } from "../lib/format";
import { formatDose } from "../lib/exposure";
import { formatMinutes } from "../lib/compare";
import AirBriefing from "./AirBriefing";
import "./RunningCompanion.css";

type Question = "plan" | "best" | "later" | "outlook" | "trust";
const QUESTIONS: { id: Question; title: string }[] = [
  { id: "plan", title: "My current plan" }, { id: "best", title: "Lowest estimated dose?" },
  { id: "later", title: "What if I leave later?" }, { id: "outlook", title: "Air outlook" }, { id: "trust", title: "How reliable is this?" },
];

interface Choice { slot: number; score: RouteScore; duration: number }

export function companionChoices(data: CompareResponse, selectedSlot: number, selectedRouteId: string | null) {
  const choices: Choice[] = data.options.flatMap((option, slot) => option.scores.flatMap((score) => {
    const route = data.routes.find((r) => r.route_id === score.route_id);
    return route && score.dose_ug != null && Number.isFinite(score.dose_ug) && score.dose_ug >= 0 && score.quality !== "unavailable"
      ? [{ slot, score, duration: route.duration_s }] : [];
  }));
  const ordered = [...choices].sort((a, b) => a.score.dose_ug! - b.score.dose_ug! || a.duration - b.duration || b.slot - a.slot || a.score.route_id.localeCompare(b.score.route_id));
  const current = choices.find((c) => c.slot === selectedSlot && c.score.route_id === selectedRouteId) ?? null;
  const later = current ? choices.find((c) => c.slot > selectedSlot && c.score.route_id === current.score.route_id) ?? null : null;
  return { current, best: ordered[0] ?? null, later };
}

interface Props {
  context: ContextResponse;
  data: CompareResponse | null;
  slot: number;
  selectedRouteId: string | null;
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
  const choices = data ? companionChoices(data, slot, selectedRouteId) : null;
  const choice = question === "best" ? choices?.best : question === "later" ? choices?.later : choices?.current;
  const departure = choice && data ? data.options[choice.slot]?.departure_utc : null;
  const arrival = departure && choice ? new Date(Date.parse(departure) + choice.duration * 1000).toISOString() : null;
  const currentDose = choices?.current?.score.dose_ug;
  const delta = currentDose != null && choice?.score.dose_ug != null ? currentDose - choice.score.dose_ug : null;
  const airMap = context.air_map;
  const supported = airMap?.cells.filter((cell) => cell.pm25_ug_m3 !== null && cell.quality !== "unavailable") ?? [];
  const referenceMean = supported.length ? supported.reduce((sum, cell) => sum + cell.pm25_ug_m3!, 0) / supported.length : null;
  const now = Date.now();
  const outlook = airMap?.hours.filter((hour) => hour.factor !== null && Date.parse(hour.time_utc) >= now && Date.parse(hour.time_utc) <= now + 86_400_000)
    .sort((a, b) => a.factor! - b.factor!)[0];
  const show = () => { setOpen(true); dialog.current?.showModal(); };

  return <>
    <button className="companion-launch button" type="button" onClick={show}>Running companion</button>
    <dialog className="companion-drawer" ref={dialog} aria-labelledby="companion-title" onClose={() => setOpen(false)}
      onClick={(event) => { if (event.currentTarget === event.target) dialog.current?.close(); }}>
      {open && <div className="companion-body">
        <header className="companion-head"><div><h2 id="companion-title">Running companion</h2><p>Plan your run using BreathRoute’s estimates.</p></div>
          <button type="button" className="button button-secondary" aria-label="Close running companion" onClick={() => dialog.current?.close()}>×</button></header>
        <div className="companion-questions" role="group" aria-label="Ask about your trip">
          {QUESTIONS.map((q) => <button key={q.id} className="button button-secondary" type="button" aria-pressed={question === q.id} onClick={() => setQuestion(q.id)}>{q.title}</button>)}
        </div>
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
            <h3>{question === "best" ? "Lowest estimate in your comparison window" : question === "later" ? "Next departure on your selected route" : "Your selected trip"}</h3>
            <p>Leave <strong>{formatTimeIST(departure)} IST</strong> on {formatDateIST(departure)} · arrive approximately {formatTimeIST(arrival)} IST{formatDateIST(arrival) !== formatDateIST(departure) ? ` on ${formatDateIST(arrival)}` : ""} · {formatMinutes(choice.duration)}.</p>
            <p><strong>{formatDose(choice.score.dose_ug!)}</strong> estimated inhaled PM2.5.</p>
            {question !== "plan" && delta !== null && <p>{Math.abs(delta) < 0.05 ? "Approximately the same estimated dose as your current selection." : `${formatDose(Math.abs(delta))} ${delta > 0 ? "less" : "more"} estimated PM2.5 than your current selection.`}</p>}
            {choice.score.quality === "limited" && <p>Limited spatial coverage. Treat the estimate as approximate.</p>}
            {question !== "plan" && <><p>Check your arrival deadline before using this option.</p><button type="button" className="button button-secondary" onClick={() => { props.onApply(choice.slot, choice.score.route_id); dialog.current?.close(); }}>Use this option</button></>}
          </> : <p>{!data ? "Compare a trip first to get a recommendation based on your routes and departure times." : "No usable estimate is available for that question in this comparison window."}</p>}
        </section>
        {props.canMystery && <div className="companion-questions">
          {[3000, 5000].map((distance) => <button key={distance} type="button" className="button button-secondary" onClick={() => { dialog.current?.close(); props.onMystery(distance); }}>Mystery run · {distance / 1000} km</button>)}
        </div>}
        {props.canPlay && <AirBriefing dataMode={context.data_mode} replayId={context.replay?.replay_id} />}
        <p className="companion-note">Answers use the existing route scores and validation data. Voice briefing is provided by Amazon Polly.</p>
      </div>}
    </dialog>
  </>;
}
