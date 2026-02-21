import type { FocusState, StateSnapshot } from "@shared/types";

interface FocusMeterProps {
  state: FocusState;
  snapshot?: StateSnapshot;
}

const scoreFromState = (state: FocusState): number => {
  if (state === "FOCUSED") {
    return 88;
  }
  if (state === "DISTRACTED") {
    return 45;
  }
  return 25;
};

const colorFromState = (state: FocusState): string => {
  if (state === "FOCUSED") {
    return "#2e8b57";
  }
  if (state === "DISTRACTED") {
    return "#e09f3e";
  }
  return "#cf4d5d";
};

export const FocusMeter = ({ state, snapshot }: FocusMeterProps) => {
  const score = scoreFromState(state);
  const color = colorFromState(state);

  return (
    <section className="panel focus-meter">
      <div className="panel-header">
        <h3>Focus Meter</h3>
        <span className={`state-pill state-${state.toLowerCase()}`}>{state}</span>
      </div>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: `${score}%`, backgroundColor: color }} />
      </div>
      <p className="small-note">
        face missing: {snapshot?.faceMissingSeconds.toFixed(1) ?? "0.0"}s · gaze away: {snapshot?.gazeAwaySeconds.toFixed(1) ?? "0.0"}s ·
        stable screen: {snapshot?.screenStableSeconds.toFixed(1) ?? "0.0"}s
      </p>
    </section>
  );
};
