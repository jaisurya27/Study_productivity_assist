import { FIXED_ATTENTION_THRESHOLDS } from "@shared/constants";
import type { AppSettings, FocusState, MetricsEvent, StateSnapshot } from "@shared/types";

interface SampleEntry {
  ts: number;
  durationSeconds: number;
  faceMissing: boolean;
  gazeAway: boolean;
  headOffscreen: boolean;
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
  private consecutiveFaceMissingSeconds = 0;
  private consecutiveGazeAwaySeconds = 0;
  private consecutiveHeadOffscreenSeconds = 0;
  private consecutiveHeadDownSeconds = 0;
  private lastStateChangeTs = Date.now();

  reset(ts = Date.now()): void {
    this.samples = [];
    this.lastTs = null;
    this.currentState = "FOCUSED";
    this.stableScreenSeconds = 0;
    this.interactionIdleSeconds = 0;
    this.consecutiveFaceMissingSeconds = 0;
    this.consecutiveGazeAwaySeconds = 0;
    this.consecutiveHeadOffscreenSeconds = 0;
    this.consecutiveHeadDownSeconds = 0;
    this.lastStateChangeTs = ts;
  }

  getCurrentState(): FocusState {
    return this.currentState;
  }

  isHeadCentered(metrics: MetricsEvent): boolean {
    if (!metrics.webcam.facePresent) {
      return false;
    }

    const gazeReliable =
      metrics.webcam.gazeModelSource === "mediapipe_iris" &&
      (metrics.webcam.gazeConfidence ?? 0) >= FIXED_ATTENTION_THRESHOLDS.gazeConfidenceMin;
    const gazeCentered = !gazeReliable || metrics.webcam.gazeCentered;
    const yawAligned =
      Math.abs(metrics.webcam.headYaw) <= FIXED_ATTENTION_THRESHOLDS.gazeYawDegrees;
    const pitchAligned =
      Math.abs(metrics.webcam.headPitch) <= FIXED_ATTENTION_THRESHOLDS.gazePitchDegrees;
    const notLookingDown =
      metrics.webcam.headPitch <= FIXED_ATTENTION_THRESHOLDS.headDownPitchDegrees;

    return yawAligned && pitchAligned && notLookingDown && gazeCentered;
  }

  forceFocused(ts = Date.now()): StateSnapshot {
    this.samples = [];
    this.stableScreenSeconds = 0;
    this.interactionIdleSeconds = 0;
    this.consecutiveFaceMissingSeconds = 0;
    this.consecutiveGazeAwaySeconds = 0;
    this.consecutiveHeadOffscreenSeconds = 0;
    this.consecutiveHeadDownSeconds = 0;
    this.lastTs = ts;
    this.currentState = "FOCUSED";
    this.lastStateChangeTs = ts;
    return this.getSnapshot();
  }

  getSnapshot(): StateSnapshot {
    const faceMissingSeconds = this.sumBy((sample) => sample.faceMissing);
    const gazeAwaySeconds = this.sumBy((sample) => sample.gazeAway);
    const headOffscreenSeconds = this.sumBy((sample) => sample.headOffscreen);
    const headDownSeconds = this.sumBy((sample) => sample.headDown);

    return {
      currentState: this.currentState,
      faceMissingSeconds,
      gazeAwaySeconds,
      consecutiveGazeAwaySeconds: this.consecutiveGazeAwaySeconds,
      headOffscreenSeconds,
      consecutiveHeadOffscreenSeconds: this.consecutiveHeadOffscreenSeconds,
      headDownSeconds,
      screenStableSeconds: this.stableScreenSeconds,
      interactionIdleSeconds: this.interactionIdleSeconds,
      lastStateChangeTs: this.lastStateChangeTs
    };
  }

  ingest(metrics: MetricsEvent, settings: AppSettings): StateTransitionResult {
    const ts = metrics.ts;
    const dtSeconds = this.lastTs ? Math.max(0.1, (ts - this.lastTs) / 1000) : settings.sampleIntervalMs / 1000;
    this.lastTs = ts;

    const faceMissing = !metrics.webcam.facePresent;
    const gazeReliable =
      metrics.webcam.gazeModelSource === "mediapipe_iris" &&
      (metrics.webcam.gazeConfidence ?? 0) >= FIXED_ATTENTION_THRESHOLDS.gazeConfidenceMin;
    const gazeAway = gazeReliable ? metrics.webcam.gazeAway : false;
    const headOffscreen =
      metrics.webcam.facePresent &&
      (Math.abs(metrics.webcam.headYaw) > FIXED_ATTENTION_THRESHOLDS.gazeYawDegrees ||
        Math.abs(metrics.webcam.headPitch) > FIXED_ATTENTION_THRESHOLDS.gazePitchDegrees ||
        gazeAway);
    const headDown =
      metrics.webcam.facePresent &&
      metrics.webcam.headPitch > FIXED_ATTENTION_THRESHOLDS.headDownPitchDegrees;

    this.samples.push({
      ts,
      durationSeconds: dtSeconds,
      faceMissing,
      gazeAway,
      headOffscreen,
      headDown
    });

    const minTs = ts - WINDOW_SECONDS * 1000;
    this.samples = this.samples.filter((sample) => sample.ts >= minTs);

    const faceMissingSeconds = this.sumBy((sample) => sample.faceMissing);
    const gazeAwaySeconds = this.sumBy((sample) => sample.gazeAway);
    const headOffscreenSeconds = this.sumBy((sample) => sample.headOffscreen);
    const headDownSeconds = this.sumBy((sample) => sample.headDown);

    if (faceMissing) {
      this.consecutiveFaceMissingSeconds += dtSeconds;
    } else {
      this.consecutiveFaceMissingSeconds = 0;
    }

    if (gazeAway && metrics.webcam.facePresent) {
      this.consecutiveGazeAwaySeconds += dtSeconds;
    } else {
      this.consecutiveGazeAwaySeconds = 0;
    }

    if (headOffscreen) {
      this.consecutiveHeadOffscreenSeconds += dtSeconds;
    } else {
      this.consecutiveHeadOffscreenSeconds = 0;
    }

    if (headDown) {
      this.consecutiveHeadDownSeconds += dtSeconds;
    } else {
      this.consecutiveHeadDownSeconds = 0;
    }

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
      this.consecutiveFaceMissingSeconds >= FIXED_ATTENTION_THRESHOLDS.faceMissingSeconds ||
      this.consecutiveGazeAwaySeconds >= FIXED_ATTENTION_THRESHOLDS.gazeAwaySeconds ||
      this.consecutiveHeadOffscreenSeconds >= FIXED_ATTENTION_THRESHOLDS.headOffscreenSeconds ||
      this.consecutiveHeadDownSeconds >= FIXED_ATTENTION_THRESHOLDS.headDownSeconds;

    let nextState: FocusState = "FOCUSED";

    if (isStuck) {
      nextState = "STUCK";
      reasons.push("stable_screen", "low_interaction");
    } else if (isDistracted) {
      nextState = "DISTRACTED";
      if (this.consecutiveFaceMissingSeconds >= FIXED_ATTENTION_THRESHOLDS.faceMissingSeconds) {
        reasons.push("face_missing");
      }
      if (this.consecutiveGazeAwaySeconds >= FIXED_ATTENTION_THRESHOLDS.gazeAwaySeconds) {
        reasons.push("gaze_away");
      }
      if (
        this.consecutiveHeadOffscreenSeconds >= FIXED_ATTENTION_THRESHOLDS.headOffscreenSeconds
      ) {
        reasons.push("head_offscreen_3s");
      }
      if (this.consecutiveHeadDownSeconds >= FIXED_ATTENTION_THRESHOLDS.headDownSeconds) {
        reasons.push("head_down");
      }
    }

    const changed = nextState !== this.currentState;
    if (changed) {
      this.currentState = nextState;
      this.lastStateChangeTs = ts;
    }

    const snapshot = this.getSnapshot();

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
