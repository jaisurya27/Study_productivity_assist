import type { AppSettings, FocusState, MetricsEvent, StateSnapshot } from "@shared/types";

interface SampleEntry {
  ts: number;
  durationSeconds: number;
  faceMissing: boolean;
  gazeAway: boolean;
  headDown: boolean;
}

export interface StateTransitionResult {
  state: FocusState;
  changed: boolean;
  reasons: string[];
  snapshot: StateSnapshot;
}

const WINDOW_SECONDS = 60;

export class FocusStateMachine {
  private samples: SampleEntry[] = [];
  private lastTs: number | null = null;
  private currentState: FocusState = "FOCUSED";
  private stableScreenSeconds = 0;
  private interactionIdleSeconds = 0;
  private lastStateChangeTs = Date.now();

  reset(ts = Date.now()): void {
    this.samples = [];
    this.lastTs = null;
    this.currentState = "FOCUSED";
    this.stableScreenSeconds = 0;
    this.interactionIdleSeconds = 0;
    this.lastStateChangeTs = ts;
  }

  getCurrentState(): FocusState {
    return this.currentState;
  }

  ingest(metrics: MetricsEvent, settings: AppSettings): StateTransitionResult {
    const ts = metrics.ts;
    const dtSeconds = this.lastTs ? Math.max(0.1, (ts - this.lastTs) / 1000) : settings.sampleIntervalMs / 1000;
    this.lastTs = ts;

    const faceMissing = !metrics.webcam.facePresent;
    const gazeAway = metrics.webcam.gazeAway;
    const headDown = metrics.webcam.headPitch > settings.thresholds.gazePitchDegrees;

    this.samples.push({
      ts,
      durationSeconds: dtSeconds,
      faceMissing,
      gazeAway,
      headDown
    });

    const minTs = ts - WINDOW_SECONDS * 1000;
    this.samples = this.samples.filter((sample) => sample.ts >= minTs);

    const faceMissingSeconds = this.sumBy((sample) => sample.faceMissing);
    const gazeAwaySeconds = this.sumBy((sample) => sample.gazeAway);
    const headDownSeconds = this.sumBy((sample) => sample.headDown);

    const screenAvailable =
      metrics.screen.screenHash !== "screen-disabled" && metrics.screen.screenHash !== "no-screen";

    if (!screenAvailable || metrics.screen.pageChanged) {
      this.stableScreenSeconds = 0;
    } else {
      this.stableScreenSeconds += dtSeconds;
    }

    if (metrics.interactionActive) {
      this.interactionIdleSeconds = 0;
    } else {
      this.interactionIdleSeconds += dtSeconds;
    }

    const reasons: string[] = [];

    const isStuck =
      this.stableScreenSeconds >= settings.thresholds.stuckStableScreenSeconds &&
      this.interactionIdleSeconds >= settings.thresholds.stuckMaxInteractionIdleSeconds &&
      metrics.webcam.facePresent;

    const isDistracted =
      faceMissingSeconds > settings.thresholds.faceMissingSeconds ||
      gazeAwaySeconds > settings.thresholds.gazeAwaySeconds ||
      headDownSeconds > settings.thresholds.headDownSeconds;

    let nextState: FocusState = "FOCUSED";

    if (isStuck) {
      nextState = "STUCK";
      reasons.push("stable_screen", "low_interaction");
    } else if (isDistracted) {
      nextState = "DISTRACTED";
      if (faceMissingSeconds > settings.thresholds.faceMissingSeconds) {
        reasons.push("face_missing");
      }
      if (gazeAwaySeconds > settings.thresholds.gazeAwaySeconds) {
        reasons.push("gaze_away");
      }
      if (headDownSeconds > settings.thresholds.headDownSeconds) {
        reasons.push("head_down");
      }
    }

    const changed = nextState !== this.currentState;
    if (changed) {
      this.currentState = nextState;
      this.lastStateChangeTs = ts;
    }

    const snapshot: StateSnapshot = {
      currentState: this.currentState,
      faceMissingSeconds,
      gazeAwaySeconds,
      headDownSeconds,
      screenStableSeconds: this.stableScreenSeconds,
      interactionIdleSeconds: this.interactionIdleSeconds,
      lastStateChangeTs: this.lastStateChangeTs
    };

    return {
      state: nextState,
      changed,
      reasons,
      snapshot
    };
  }

  private sumBy(selector: (sample: SampleEntry) => boolean): number {
    return this.samples.reduce((acc, sample) => {
      if (!selector(sample)) {
        return acc;
      }
      return acc + sample.durationSeconds;
    }, 0);
  }
}
