import type { AppSettings } from "./types";

export const IPC_CHANNELS = {
  START_SESSION: "session:start",
  STOP_SESSION: "session:stop",
  REQUEST_HELP: "session:request-help",
  ACKNOWLEDGE_FOCUS: "session:ack-focus",
  METRICS_EVENT: "metrics:event",
  ACTION: "main:action",
  GET_STATUS: "session:get-status",
  GET_DESKTOP_SOURCE: "desktop:get-source",
  GET_SETTINGS: "settings:get",
  SAVE_SETTINGS: "settings:save",
  GET_REPORT: "report:get",
  CREATE_FLASHCARD: "flashcard:create",
  GENERATE_ASSIST: "assist:generate",
  GET_HISTORY: "history:get",
  OPEN_EXTERNAL: "shell:open-external",
  RESOLVE_LOCAL_IMAGE: "media:resolve-local-image",
  OPEN_SETTINGS: "ui:open-settings",
  OPEN_DASHBOARD: "ui:open-dashboard"
} as const;

export const DEFAULT_SETTINGS: AppSettings = {
  enableScreenCapture: false,
  enableWebcam: true,
  enableMic: true,
  enableNudges: true,
  saveScreenshotsOnTriggers: false,
  recordAudioClipsOnStuck: false,
  enableFocusWidget: false,
  enableDemoMode: false,
  sampleIntervalMs: 2000,
  attentionFps: 7,
  assistCooldownMs: 30000,
  nudgeCooldownMs: 20000,
  thresholds: {
    faceMissingSeconds: 3,
    gazeAwaySeconds: 3,
    headDownSeconds: 5,
    stuckStableScreenSeconds: 30,
    stuckMaxInteractionIdleSeconds: 20,
    gazeYawDegrees: 20,
    gazePitchDegrees: 20,
    screenChangeThreshold: 0.12
  }
};

export const FIXED_ATTENTION_THRESHOLDS = {
  faceMissingSeconds: 3,
  gazeAwaySeconds: 4,
  headOffscreenSeconds: 3,
  headDownSeconds: 2,
  gazeYawDegrees: 18,
  gazePitchDegrees: 18,
  headDownPitchDegrees: 6,
  gazeConfidenceMin: 0.55,
  webcamSnapshotLeadSeconds: 2
} as const;

export const APP_NAME = "Lock-In";
