export type FocusState = "FOCUSED" | "DISTRACTED" | "STUCK";

export interface Thresholds {
  faceMissingSeconds: number;
  gazeAwaySeconds: number;
  headDownSeconds: number;
  stuckStableScreenSeconds: number;
  stuckMaxInteractionIdleSeconds: number;
  gazeYawDegrees: number;
  gazePitchDegrees: number;
  screenChangeThreshold: number;
}

export interface AppSettings {
  enableScreenCapture: boolean;
  enableWebcam: boolean;
  enableMic: boolean;
  enableNudges: boolean;
  saveScreenshotsOnTriggers: boolean;
  recordAudioClipsOnStuck: boolean;
  enableFocusWidget: boolean;
  enableDemoMode: boolean;
  sampleIntervalMs: number;
  attentionFps: number;
  assistCooldownMs: number;
  nudgeCooldownMs: number;
  thresholds: Thresholds;
}

export interface ScreenMetrics {
  screenHash: string;
  changeScore: number;
  screenStableSeconds: number;
  screenshotDataUrl?: string;
  gazeCropDataUrl?: string;
  ocrText?: string;
  ocrStatus?: "disabled" | "loading" | "ready" | "no_text" | "error";
  ocrError?: string;
  gazePixelX?: number;
  gazePixelY?: number;
  gazeScreenX?: number;
  gazeScreenY?: number;
  gazeConfidence?: number;
  windowTitle?: string;
  contextText?: string;
  pageChanged: boolean;
}

export interface WebcamMetrics {
  facePresent: boolean;
  headYaw: number;
  headPitch: number;
  gazeCentered: boolean;
  gazeAway: boolean;
  gazeScreenX?: number;
  gazeScreenY?: number;
  gazeConfidence?: number;
  gazeModelSource?: "mediapipe_iris" | "head_pose_fallback" | "face_detector_fallback" | "none";
  irisCenterX?: number;
  irisCenterY?: number;
  snapshotDataUrl?: string;
  blinkRate?: number;
}

export interface MicMetrics {
  speechActive: boolean;
  speechSeconds: number;
  avgEnergy?: number;
  singingLike?: boolean;
  clipDataUrl?: string;
}

export interface MetricsEvent {
  ts: number;
  interactionActive: boolean;
  screen: ScreenMetrics;
  webcam: WebcamMetrics;
  mic: MicMetrics;
  manualHelpRequested?: boolean;
  demoMode?: boolean;
}

export interface PersistedEvent {
  id?: number;
  sessionId: number;
  ts: number;
  screenHash: string;
  state: FocusState;
  facePresent: boolean;
  yaw: number;
  pitch: number;
  gazeCentered: boolean;
  speechActive: boolean;
  speechSeconds: number;
  contextText?: string;
  screenshotPathOptional?: string;
  uiActionJson?: string;
}

export interface SegmentRecord {
  id?: number;
  sessionId: number;
  type: FocusState;
  startTs: number;
  endTs: number;
  evidenceJson: string;
}

export interface FlashcardRecord {
  id?: number;
  sessionId: number;
  createdTs: number;
  question: string;
  answer: string;
  sourceEventIdOptional?: number;
}

export interface FlashcardInput {
  sessionId: number;
  question: string;
  answer: string;
  sourceEventIdOptional?: number;
}

export interface SessionRecord {
  id?: number;
  startTs: number;
  endTs?: number;
  settingsJson: string;
}

export type MainActionType =
  | "none"
  | "show_nudge"
  | "show_assist_popup"
  | "capture_trigger_screenshot"
  | "update_state";

export interface MainAction {
  type: MainActionType;
  state?: FocusState;
  reason?: string;
  payload?: Record<string, unknown>;
}

export interface StateSnapshot {
  currentState: FocusState;
  faceMissingSeconds: number;
  gazeAwaySeconds: number;
  consecutiveGazeAwaySeconds: number;
  headOffscreenSeconds: number;
  consecutiveHeadOffscreenSeconds: number;
  headDownSeconds: number;
  screenStableSeconds: number;
  interactionIdleSeconds: number;
  lastStateChangeTs: number;
}

export interface SessionStatus {
  running: boolean;
  sessionId: number | null;
  state: FocusState;
  startedAt?: number;
}

export interface StopSessionResult {
  status: SessionStatus;
  report: ReportData | null;
}

export interface DesktopSource {
  id: string;
  name: string;
}

export interface SessionSummary {
  session: SessionRecord;
  events: PersistedEvent[];
  segments: SegmentRecord[];
  flashcards: FlashcardRecord[];
}

export interface TopStuckContext {
  eventId: number;
  ts: number;
  contextText?: string;
  screenshotPathOptional?: string;
}

export interface ReportCapturedImage {
  eventId: number;
  ts: number;
  imagePath: string;
  source: "webcam_distracted" | "trigger_screenshot";
}

export interface ReportData {
  sessionId: number;
  startedAt: number;
  endedAt: number;
  distractedSegments: SegmentRecord[];
  stuckSegments: SegmentRecord[];
  topStuckContexts: TopStuckContext[];
  capturedImages: ReportCapturedImage[];
  flashcards: FlashcardRecord[];
}

export interface AssistRequest {
  rawText?: string;
  contextText?: string;
  keywords?: string[];
}

export interface AssistSuggestion {
  simplify: string;
  intuition: string;
  visualKeywords: string[];
  vocabulary: Array<{ term: string; definition: string }>;
  rapVersion?: string;
}

export interface StudyApi {
  startSession: () => Promise<SessionStatus>;
  stopSession: () => Promise<StopSessionResult>;
  getSessionStatus: () => Promise<SessionStatus>;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  getDesktopSource: () => Promise<DesktopSource | null>;
  sendMetricsEvent: (metrics: MetricsEvent) => void;
  requestHelp: () => Promise<MainAction>;
  acknowledgeFocus: () => Promise<MainAction>;
  getReport: (sessionId?: number) => Promise<ReportData | null>;
  getHistory: (limit?: number) => Promise<SessionRecord[]>;
  createFlashcard: (input: FlashcardInput) => Promise<number>;
  generateAssist: (request: AssistRequest) => Promise<AssistSuggestion>;
  openExternal: (url: string) => Promise<boolean>;
  resolveLocalImage: (filePath: string) => Promise<string | null>;
  onAction: (listener: (action: MainAction) => void) => () => void;
  onOpenSettings: (listener: () => void) => () => void;
  onOpenDashboard: (listener: () => void) => () => void;
}
