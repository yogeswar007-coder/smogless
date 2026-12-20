/**
 * The routes, as choices, the way ride apps list ride options: what kind of
 * route it is, how long it takes, and one comparison with the fastest.
 * Beside the distance, the modelled figure the comparison comes from: the
 * PM2.5 you'd breathe in. The route's average air is in "What this means for you".
 * The suggested route comes first; picking a card highlights it on the map.
 */
import "./RouteOptions.css";
import type { CompareResponse, DepartureOption, RouteScore } from "../api/types";
import { formatMinutes, routeLabel, routeRole, vsFastest } from "../lib/compare";
import { pm25Band } from "../lib/aqi";
import { formatDistance } from "../lib/format";

interface RouteOptionsProps {
  data: CompareResponse;
  option: DepartureOption;
  /** The route the headline recommends; listed first. */
  suggestedRouteId: string | null;
  selectedRouteId: string | null;
  /** False when the same caveat applies to every route and is said once above. */
  showQuality: boolean;
  onSelect: (routeId: string) => void;
}

/** A short word on how much to trust this route's estimate, or null when it's fine. */
function qualityWord(score: RouteScore | null): string | null {
  if (!score || score.quality === "unavailable" || score.dose_ug === null) return null; // handled as "no estimate"
  if (score.quality === "limited") return "Rough estimate, few air stations nearby";
  return null;
}

export default function RouteOptions({ data, option, suggestedRouteId, selectedRouteId, showQuality, onSelect }: RouteOptionsProps) {
  const isLoop = data.trip_type === "loop";
  const scoreOf = (id: string | null) => (id ? (option.scores.find((s) => s.route_id === id) ?? null) : null);
  const fastestScore = scoreOf(option.fastest_route_id);
  const ordered = [...data.routes].sort(
    (a, b) =>
      Number(b.route_id === suggestedRouteId) - Number(a.route_id === suggestedRouteId) ||
      a.duration_s - b.duration_s ||
      a.route_id.localeCompare(b.route_id),
  );

  // When every route is in the same air band, say it once above them, not on each card.
  const bands = option.scores.flatMap((s) => (s.mean_pm25_ug_m3 === null ? [] : [pm25Band(s.mean_pm25_ug_m3)]));
  const shared = data.routes.length > 1 && bands.length > 0 && bands.every((b) => b?.label === bands[0]?.label) ? bands[0] : null;

  return (
    <div className="route-options">
      <h3 className="visually-hidden">{isLoop ? "Loops" : "Routes"}</h3>
      {shared && (
        <p className="route-options-air">
          <span className="route-options-swatch" style={{ background: shared.color }} aria-hidden="true" />
          {shared.label} air on every {isLoop ? "loop" : "route"}
        </p>
      )}
      <ul className="route-options-list">
        {ordered.map((route) => {
          const role = routeRole(route.route_id, option);
          const score = scoreOf(route.route_id);
          const isFastest = route.route_id === option.fastest_route_id;
          const compare = isFastest ? null : vsFastest(score, fastestScore, role === "lower", isLoop);
          const noEstimate = !score || score.dose_ug === null;
          const quality = showQuality ? qualityWord(score) : null;
          const name = data.routes.length === 1 ? (isLoop ? "Only loop" : "Only route") : routeLabel(role, isLoop);
          return (
            <li key={route.route_id}>
              <button
                type="button"
                className="route-option"
                data-role={role}
                aria-pressed={route.route_id === selectedRouteId}
                onClick={() => onSelect(route.route_id)}
              >
                <span className="route-option-swatch" aria-hidden="true" />
                <span className="route-option-main">
                  <span className="route-option-name">{name}</span>
                  <span className="route-option-sub">
                    {noEstimate ? (
                      <span className="route-option-none">No pollution estimate</span>
                    ) : (
                      compare && (
                        <span className={`route-option-${compare.tone}`}>{compare.text}</span>
                      )
                    )}
                    <span className="route-option-distance">{formatDistance(route.distance_m)}</span>
                    {/* The air in words people know from the AQI; the numbers are in "What this means for you". */}
                    {!shared && !noEstimate && score && score.mean_pm25_ug_m3 !== null && (
                      <span className="route-option-air">{pm25Band(score.mean_pm25_ug_m3)?.label} air</span>
                    )}
                  </span>
                  {quality && <span className="route-option-quality">{quality}</span>}
                </span>
                <span className="route-option-time">{formatMinutes(route.duration_s)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
