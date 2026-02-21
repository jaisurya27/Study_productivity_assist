import fs from "node:fs";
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
    }

    const triggeredActionTypes: string[] = [];
    const now = metrics.ts;

    if (
      transition.state === "DISTRACTED" &&
      settings.enableNudges &&
      now - this.lastNudgeTs >= settings.nudgeCooldownMs
    ) {
      this.lastNudgeTs = now;
      const nudgeAction: MainAction = {
        type: "show_nudge",
        state: transition.state,
        reason: transition.reasons.join(",") || "distracted",
        payload: {
          message: "Back on track?",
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
    if (
      settings.saveScreenshotsOnTriggers &&
      triggeredActionTypes.length > 0 &&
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

    const uiActionJson =
      triggeredActionTypes.length > 0 || audioClipPath
        ? JSON.stringify({
            actions: triggeredActionTypes,
            reasons: transition.reasons,
            audioClipPath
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

    return {
      state: transition.state,
      actions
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

    const filename = `${baseName}.${ext}`;
    const fullPath = path.join(folder, filename);
    fs.writeFileSync(fullPath, Buffer.from(payload, "base64"));

    return fullPath;
  }
}
