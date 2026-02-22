import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AppSettings,
  FlashcardInput,
  FocusState,
  MainAction,
  MetricsEvent,
  ReportData,
  SegmentRecord,
  SessionRecord,
  SessionStatus
} from "@shared/types";
import { FIXED_ATTENTION_THRESHOLDS } from "@shared/constants";
import { generateAssistSuggestion, makeFlashcardFromText } from "./assist";
import { StudyDatabase } from "./db";
import { SettingsStore } from "./settings-store";
import { FocusStateMachine } from "./state-machine";

export interface MetricsProcessingResult {
  actions: MainAction[];
  state: FocusState;
}

export class SessionController {
  private readonly machine = new FocusStateMachine();
  private activeSessionId: number | null = null;
  private startedAt: number | null = null;
  private currentSegmentType: FocusState | null = null;
  private currentSegmentStartTs: number | null = null;
  private lastNudgeTs = 0;
  private lastAssistTs = 0;
  private manualAssistRequested = false;
  private loggedGazeCropFolder = false;
  private loggedCaptureFolders = new Set<string>();
  private lastMetrics: MetricsEvent | null = null;
  private loggedOcrFilePath = false;
  private ocrLogPath: string | null = null;
  private ocrTickCount = 0;

  constructor(
    private readonly db: StudyDatabase,
    private readonly settingsStore: SettingsStore,
    private readonly appDataPath: string
  ) {}

  getSettings(): AppSettings {
    return this.settingsStore.get();
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    return this.settingsStore.save(patch);
  }

  startSession(): SessionStatus {
    if (this.activeSessionId) {
      return this.getStatus();
    }

    const settings = this.getSettings();
    const startTs = Date.now();
    const sessionId = this.db.startSession(startTs, JSON.stringify(settings));

    this.activeSessionId = sessionId;
    this.startedAt = startTs;
    this.currentSegmentType = "FOCUSED";
    this.currentSegmentStartTs = startTs;
    this.manualAssistRequested = false;
    this.loggedGazeCropFolder = false;
    this.loggedCaptureFolders.clear();
    this.lastMetrics = null;
    this.lastNudgeTs = 0;
    this.lastAssistTs = 0;
    this.loggedOcrFilePath = false;
    this.ocrTickCount = 0;
    this.prepareOcrLogFile(sessionId, startTs);
    this.machine.reset(startTs);

    return this.getStatus();
  }

  stopSession(): { status: SessionStatus; report: ReportData | null } {
    if (!this.activeSessionId) {
      return { status: this.getStatus(), report: null };
    }

    const sessionId = this.activeSessionId;
    const now = Date.now();

    this.closeCurrentSegment(now, ["session_stop"]);
    this.db.stopSession(sessionId, now);
    this.generateSessionFlashcards(sessionId);

    this.activeSessionId = null;
    this.startedAt = null;
    this.currentSegmentType = null;
    this.currentSegmentStartTs = null;
    this.manualAssistRequested = false;
    this.lastMetrics = null;
    this.machine.reset(now);

    return {
      status: this.getStatus(),
      report: this.db.getReport(sessionId)
    };
  }

  getStatus(): SessionStatus {
    return {
      running: Boolean(this.activeSessionId),
      sessionId: this.activeSessionId,
      state: this.machine.getCurrentState(),
      startedAt: this.startedAt ?? undefined
    };
  }

  requestManualAssist(): MainAction {
    this.manualAssistRequested = true;

    if (!this.activeSessionId) {
      return {
        type: "show_assist_popup",
        reason: "manual_request_without_session",
        payload: {
          running: false
        }
      };
    }

    this.lastAssistTs = Date.now();
    return {
      type: "show_assist_popup",
      state: this.machine.getCurrentState(),
      reason: "manual_request",
      payload: {
        sessionId: this.activeSessionId
      }
    };
  }

  processMetrics(metrics: MetricsEvent): MetricsProcessingResult {
    this.lastMetrics = metrics;

    if (!this.activeSessionId) {
      return {
        state: this.machine.getCurrentState(),
        actions: [
          {
            type: "update_state",
            state: this.machine.getCurrentState(),
            payload: { running: false }
          }
        ]
      };
    }

    const settings = this.getSettings();
    const transition = this.machine.ingest(metrics, settings);
    const actions: MainAction[] = [
      {
        type: "update_state",
        state: transition.state,
        reason: transition.reasons.join(",") || "tick",
        payload: {
          running: true,
          sessionId: this.activeSessionId,
          snapshot: transition.snapshot
        }
      }
    ];

    if (transition.changed) {
      this.closeCurrentSegment(metrics.ts, transition.reasons);
      this.currentSegmentType = transition.state;
      this.currentSegmentStartTs = metrics.ts;

      if (transition.state === "FOCUSED") {
        this.lastNudgeTs = 0;
      }
    }

    const triggeredActionTypes: string[] = [];
    const now = metrics.ts;
    const nudgeReasonSet = new Set(transition.reasons);
    const nudgeByHeadOrPose =
      nudgeReasonSet.has("head_offscreen_3s") ||
      nudgeReasonSet.has("head_down") ||
      nudgeReasonSet.has("gaze_away");
    const nudgeByFaceMissing = nudgeReasonSet.has("face_missing");
    const headOffscreenAlert =
      transition.snapshot.consecutiveHeadOffscreenSeconds >=
      FIXED_ATTENTION_THRESHOLDS.headOffscreenSeconds;
    const inStartupGrace =
      this.startedAt !== null ? now - this.startedAt < 8000 : false;
    const shouldNudgeSignal = headOffscreenAlert || nudgeByHeadOrPose || nudgeByFaceMissing;

    if (
      shouldNudgeSignal &&
      settings.enableNudges &&
      !inStartupGrace &&
      now - this.lastNudgeTs >= settings.nudgeCooldownMs
    ) {
      this.lastNudgeTs = now;
      const nudgeAction: MainAction = {
        type: "show_nudge",
        state: transition.state,
        reason: headOffscreenAlert ? "head_offscreen_3s" : transition.reasons.join(",") || "distracted",
        payload: {
          message: "Focus",
          snoozeSeconds: 60
        }
      };
      actions.push(nudgeAction);
      triggeredActionTypes.push(nudgeAction.type);
    }

    const shouldShowAssist =
      transition.state === "STUCK" && now - this.lastAssistTs >= settings.assistCooldownMs;

    if (shouldShowAssist || this.manualAssistRequested || metrics.manualHelpRequested) {
      this.manualAssistRequested = false;
      this.lastAssistTs = now;

      const assistAction: MainAction = {
        type: "show_assist_popup",
        state: transition.state,
        reason: shouldShowAssist ? "stuck_detected" : "manual_request",
        payload: {
          message: "Need a quick assist?",
          sessionId: this.activeSessionId
        }
      };

      actions.push(assistAction);
      triggeredActionTypes.push(assistAction.type);
    }

    let screenshotPathOptional: string | undefined;
    const shouldSaveTriggerScreenshot =
      settings.saveScreenshotsOnTriggers &&
      triggeredActionTypes.includes("show_assist_popup") &&
      Boolean(metrics.screen.screenshotDataUrl);
    if (
      shouldSaveTriggerScreenshot &&
      metrics.screen.screenshotDataUrl
    ) {
      screenshotPathOptional = this.saveDataUrl(
        metrics.screen.screenshotDataUrl,
        "screenshots",
        `${metrics.ts}-${transition.state.toLowerCase()}`
      );
    }

    let audioClipPath: string | undefined;
    if (
      settings.recordAudioClipsOnStuck &&
      transition.state === "STUCK" &&
      metrics.mic.clipDataUrl
    ) {
      audioClipPath = this.saveDataUrl(
        metrics.mic.clipDataUrl,
        "audio",
        `${metrics.ts}-stuck-clip`
      );
    }

    let webcamDistractedPath: string | undefined;
    const headOffscreenPreAlertWindow =
      transition.snapshot.consecutiveHeadOffscreenSeconds >=
      FIXED_ATTENTION_THRESHOLDS.webcamSnapshotLeadSeconds;
    if (
      metrics.webcam.snapshotDataUrl &&
      (transition.state === "DISTRACTED" ||
        headOffscreenAlert ||
        headOffscreenPreAlertWindow)
    ) {
      webcamDistractedPath = this.saveDataUrl(
        metrics.webcam.snapshotDataUrl,
        "webcam-distracted",
        `${metrics.ts}-distracted-webcam`
      );
    }

    let gazeCropTempPath: string | undefined;
    if (metrics.screen.gazeCropDataUrl) {
      gazeCropTempPath = this.saveTempDataUrl(
        metrics.screen.gazeCropDataUrl,
        "gaze-crops",
        `${metrics.ts}-gaze-crop`
      );
    }

    const uiActionJson =
      triggeredActionTypes.length > 0 || audioClipPath || gazeCropTempPath || webcamDistractedPath
        ? JSON.stringify({
            actions: triggeredActionTypes,
            reasons: transition.reasons,
            audioClipPath,
            webcamDistractedPath,
            gazeCropTempPath,
            gazePixelX: metrics.screen.gazePixelX,
            gazePixelY: metrics.screen.gazePixelY,
            gazeScreenX: metrics.screen.gazeScreenX,
            gazeScreenY: metrics.screen.gazeScreenY,
            gazeConfidence: metrics.screen.gazeConfidence,
            ocrText: metrics.screen.ocrText
          })
        : undefined;

    this.db.insertEvent({
      sessionId: this.activeSessionId,
      ts: metrics.ts,
      screenHash: metrics.screen.screenHash,
      state: transition.state,
      facePresent: metrics.webcam.facePresent,
      yaw: metrics.webcam.headYaw,
      pitch: metrics.webcam.headPitch,
      gazeCentered: metrics.webcam.gazeCentered,
      speechActive: metrics.mic.speechActive,
      speechSeconds: metrics.mic.speechSeconds,
      contextText: metrics.screen.contextText,
      screenshotPathOptional,
      uiActionJson
    });

    this.appendOcrLog(metrics);

    if (
      typeof metrics.webcam.gazeScreenX === "number" &&
      typeof metrics.webcam.gazeScreenY === "number"
    ) {
      console.log(
        `[gaze-webcam] source=${metrics.webcam.gazeModelSource ?? "none"} norm=(${metrics.webcam.gazeScreenX.toFixed(3)},${metrics.webcam.gazeScreenY.toFixed(3)}) iris=(${(metrics.webcam.irisCenterX ?? -1).toFixed(3)},${(metrics.webcam.irisCenterY ?? -1).toFixed(3)}) conf=${(metrics.webcam.gazeConfidence ?? 0).toFixed(2)}`
      );
    } else {
      console.log("[gaze-webcam] source=none unavailable");
    }

    return {
      state: transition.state,
      actions
    };
  }

  acknowledgeFocus(): MainAction {
    if (!this.activeSessionId || !this.startedAt || !this.lastMetrics) {
      return {
        type: "update_state",
        state: this.machine.getCurrentState(),
        payload: {
          running: Boolean(this.activeSessionId),
          sessionId: this.activeSessionId
        }
      };
    }

    const headAligned = this.machine.isHeadCentered(this.lastMetrics);

    if (!headAligned) {
      return {
        type: "show_nudge",
        state: this.machine.getCurrentState(),
        reason: "head_not_centered",
        payload: {
          message: "Focus"
        }
      };
    }

    const now = Date.now();
    const snapshot = this.machine.forceFocused(now);
    this.lastNudgeTs = 0;

    if (this.currentSegmentType && this.currentSegmentType !== "FOCUSED") {
      this.closeCurrentSegment(now, ["focus_ack"]);
      this.currentSegmentType = "FOCUSED";
      this.currentSegmentStartTs = now;
    }

    return {
      type: "update_state",
      state: "FOCUSED",
      reason: "focus_ack",
      payload: {
        running: true,
        sessionId: this.activeSessionId,
        snapshot
      }
    };
  }

  createFlashcard(input: FlashcardInput): number {
    return this.db.insertFlashcard(input);
  }

  generateAssist(request: { rawText?: string; contextText?: string; keywords?: string[] }) {
    return generateAssistSuggestion(request);
  }

  getHistory(limit = 20): SessionRecord[] {
    return this.db.getSessions(limit);
  }

  getReport(sessionId?: number): ReportData | null {
    const resolvedId = sessionId ?? this.db.getLatestSessionId();
    if (!resolvedId) {
      return null;
    }
    return this.db.getReport(resolvedId);
  }

  private closeCurrentSegment(endTs: number, reasons: string[]): void {
    if (!this.activeSessionId || !this.currentSegmentType || !this.currentSegmentStartTs) {
      return;
    }

    if (endTs <= this.currentSegmentStartTs) {
      return;
    }

    const segment: SegmentRecord = {
      sessionId: this.activeSessionId,
      type: this.currentSegmentType,
      startTs: this.currentSegmentStartTs,
      endTs,
      evidenceJson: JSON.stringify({ reasons })
    };

    this.db.insertSegment(segment);
  }

  private generateSessionFlashcards(sessionId: number): void {
    const summary = this.db.getSummary(sessionId);
    if (!summary || summary.flashcards.length > 0) {
      return;
    }

    const stuckEvents = summary.events
      .filter((event) => event.state === "STUCK")
      .map((event) => event.contextText?.trim() ?? "")
      .filter((text) => text.length > 8)
      .slice(0, 5);

    for (const text of stuckEvents) {
      const card = makeFlashcardFromText(text);
      this.db.insertFlashcard({
        sessionId,
        question: card.question,
        answer: card.answer
      });
    }
  }

  private saveDataUrl(dataUrl: string, subDir: string, baseName: string): string | undefined {
    const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
    if (!match || !this.activeSessionId) {
      return undefined;
    }

    const mime = match[1];
    const payload = match[2];
    const ext = mime.includes("png")
      ? "png"
      : mime.includes("jpeg") || mime.includes("jpg")
        ? "jpg"
        : mime.includes("wav")
          ? "wav"
          : mime.includes("webm")
            ? "webm"
            : "bin";

    const folder = path.join(
      this.appDataPath,
      "captures",
      `session-${this.activeSessionId}`,
      subDir
    );
    fs.mkdirSync(folder, { recursive: true });

    if (!this.loggedCaptureFolders.has(subDir)) {
      this.loggedCaptureFolders.add(subDir);
      console.log(`[captures] writing ${subDir} files to ${folder}`);
    }

    const filename = `${baseName}.${ext}`;
    const fullPath = path.join(folder, filename);
    fs.writeFileSync(fullPath, Buffer.from(payload, "base64"));

    if (subDir === "screenshots") {
      console.log(`[captures] saved trigger screenshot ${fullPath}`);
    }
    if (subDir === "webcam-distracted") {
      console.log(`[captures] saved distracted webcam image ${fullPath}`);
    }

    return fullPath;
  }

  private saveTempDataUrl(dataUrl: string, subDir: string, baseName: string): string | undefined {
    const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
    if (!match || !this.activeSessionId) {
      return undefined;
    }

    const mime = match[1];
    const payload = match[2];
    const ext = mime.includes("png")
      ? "png"
      : mime.includes("jpeg") || mime.includes("jpg")
        ? "jpg"
        : mime.includes("webm")
          ? "webm"
          : "bin";

    const folder = path.join(
      os.tmpdir(),
      "productive-study-tool-dev",
      `session-${this.activeSessionId}`,
      subDir
    );
    fs.mkdirSync(folder, { recursive: true });

    if (!this.loggedGazeCropFolder && subDir === "gaze-crops") {
      this.loggedGazeCropFolder = true;
      console.log(`[gaze-crops] writing development crops to ${folder}`);
    }

    const filename = `${baseName}.${ext}`;
    const fullPath = path.join(folder, filename);
    fs.writeFileSync(fullPath, Buffer.from(payload, "base64"));
    if (subDir === "gaze-crops") {
      console.log(`[gaze-crops] saved ${fullPath}`);
    }

    return fullPath;
  }

  private appendOcrLog(metrics: MetricsEvent): void {
    if (!this.activeSessionId) {
      return;
    }

    try {
      const logPath =
        this.ocrLogPath ?? path.join(path.resolve(process.cwd(), "logs"), "ocr.log");
      if (!this.loggedOcrFilePath) {
        this.loggedOcrFilePath = true;
        console.log(`[ocr-log] writing OCR text logs to ${logPath}`);
      }

      const ocrText = metrics.screen.ocrText?.trim() ?? null;
      const line = JSON.stringify({
        ts: metrics.ts,
        isoTs: new Date(metrics.ts).toISOString(),
        sessionId: this.activeSessionId,
        screenHash: metrics.screen.screenHash,
        gazePixelX: metrics.screen.gazePixelX ?? null,
        gazePixelY: metrics.screen.gazePixelY ?? null,
        ocrStatus: metrics.screen.ocrStatus ?? null,
        ocrError: metrics.screen.ocrError ?? null,
        hasOcrText: Boolean(ocrText),
        ocrText
      });
      fs.appendFileSync(logPath, `${line}\n`, "utf8");

      this.ocrTickCount += 1;
      if (ocrText) {
        console.log(`[ocr] ${ocrText.slice(0, 120)}`);
      } else if (this.ocrTickCount % 5 === 0) {
        console.log("[ocr] no text extracted yet");
      }
    } catch (error) {
      console.warn("[ocr-log] failed to append OCR log", error);
    }
  }

  private prepareOcrLogFile(sessionId: number, startTs: number): void {
    try {
      const logsDir = path.resolve(process.cwd(), "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      this.ocrLogPath = path.join(logsDir, "ocr.log");

      const sessionStartLine = JSON.stringify({
        ts: startTs,
        isoTs: new Date(startTs).toISOString(),
        sessionId,
        event: "session_start"
      });
      fs.appendFileSync(this.ocrLogPath, `${sessionStartLine}\n`, "utf8");
      if (!this.loggedOcrFilePath) {
        this.loggedOcrFilePath = true;
        console.log(`[ocr-log] writing OCR text logs to ${this.ocrLogPath}`);
      }
    } catch (error) {
      console.warn("[ocr-log] failed to initialize OCR log file", error);
    }
  }
}
