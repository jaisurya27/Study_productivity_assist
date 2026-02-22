import { FIXED_ATTENTION_THRESHOLDS } from "@shared/constants";
import type { AppSettings, FocusState, MetricsEvent, MicMetrics, ScreenMetrics, WebcamMetrics } from "@shared/types";
import { AttentionAnalyzer } from "./attentionAnalyzer";
import { MicAnalyzer } from "./micAnalyzer";
import { ScreenCaptureService } from "./screenCapture";

const DEFAULT_SCREEN: ScreenMetrics = {
  screenHash: "screen-disabled",
  changeScore: 0,
  screenStableSeconds: 0,
  pageChanged: false,
  windowTitle: ""
};

const DEFAULT_WEBCAM: WebcamMetrics = {
  facePresent: false,
  headYaw: 0,
  headPitch: 0,
  gazeCentered: true,
  gazeAway: false,
  blinkRate: 0
};

const DEFAULT_MIC: MicMetrics = {
  speechActive: false,
  speechSeconds: 0,
  avgEnergy: 0,
  singingLike: false
};

export class CaptureEngine {
  private screenCapture = new ScreenCaptureService();
  private attention = new AttentionAnalyzer();
  private mic = new MicAnalyzer();
  private settings: AppSettings | null = null;
  private currentState: FocusState = "FOCUSED";
  private running = false;
  private timerId: number | null = null;
  private lastInteractionTs = Date.now();
  private manualHelpRequested = false;
  private pendingAudioClipCapture = false;
  private pendingWebcamSnapshotCapture = false;
  private consecutiveHeadOffscreenSeconds = 0;
  private autoHeadSnapshotArmed = true;
  private screenReady = false;
  private webcamReady = false;
  private micReady = false;
  private demoTick = 0;

  private readonly interactionListener = () => {
    this.lastInteractionTs = Date.now();
  };

  constructor(private readonly onMetrics: (metrics: MetricsEvent) => void) {}

  async start(settings: AppSettings): Promise<void> {
    if (this.running) {
      return;
    }

    this.running = true;
    this.settings = settings;
    this.lastInteractionTs = Date.now();
    this.consecutiveHeadOffscreenSeconds = 0;
    this.autoHeadSnapshotArmed = true;
    this.attachInteractionListeners();

    await this.startPipelines(settings);

    this.timerId = window.setInterval(() => {
      void this.tick();
    }, settings.sampleIntervalMs);
  }

  stop(): void {
    if (!this.running) {
      return;
    }

    if (this.timerId) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }

    this.screenCapture.stop();
    this.attention.stop();
    this.mic.stop();

    this.screenReady = false;
    this.webcamReady = false;
    this.micReady = false;
    this.running = false;
    this.settings = null;
    this.demoTick = 0;
    this.manualHelpRequested = false;
    this.pendingAudioClipCapture = false;
    this.pendingWebcamSnapshotCapture = false;
    this.consecutiveHeadOffscreenSeconds = 0;
    this.autoHeadSnapshotArmed = true;

    this.detachInteractionListeners();
  }

  async updateSettings(settings: AppSettings): Promise<void> {
    this.settings = settings;

    if (!this.running) {
      return;
    }

    if (this.timerId) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }

    this.screenCapture.stop();
    this.attention.stop();
    this.mic.stop();
    this.screenReady = false;
    this.webcamReady = false;
    this.micReady = false;
    this.consecutiveHeadOffscreenSeconds = 0;
    this.autoHeadSnapshotArmed = true;

    await this.startPipelines(settings);

    this.timerId = window.setInterval(() => {
      void this.tick();
    }, settings.sampleIntervalMs);
  }

  setCurrentState(state: FocusState): void {
    this.currentState = state;
  }

  requestManualHelpCapture(): void {
    this.manualHelpRequested = true;
  }

  requestAudioClipCapture(): void {
    this.pendingAudioClipCapture = true;
  }

  requestWebcamSnapshotCapture(): void {
    this.pendingWebcamSnapshotCapture = true;
  }

  getWebcamPreviewStream(): MediaStream | null {
    return this.attention.getStream();
  }

  private async startPipelines(settings: AppSettings): Promise<void> {
    if (settings.enableDemoMode) {
      return;
    }

    if (settings.enableScreenCapture) {
      try {
        await this.screenCapture.start();
        this.screenReady = true;
      } catch {
        this.screenReady = false;
      }
    }

    if (settings.enableWebcam) {
      try {
        await this.attention.start(settings);
        this.webcamReady = true;
      } catch {
        this.webcamReady = false;
      }
    }

    if (settings.enableMic) {
      try {
        await this.mic.start();
        this.micReady = true;
      } catch {
        this.micReady = false;
      }
    }
  }

  private async tick(): Promise<void> {
    if (!this.running || !this.settings) {
      return;
    }

    if (this.settings.enableDemoMode) {
      const demoMetrics = this.generateDemoMetrics();
      this.onMetrics(demoMetrics);
      this.manualHelpRequested = false;
      return;
    }

    const ts = Date.now();
    const interactionActive = ts - this.lastInteractionTs <= this.settings.sampleIntervalMs;

    let webcam: WebcamMetrics = DEFAULT_WEBCAM;
    if (this.settings.enableWebcam && this.webcamReady) {
      webcam = this.attention.getLatest();
      const gazeReliable =
        webcam.gazeModelSource === "mediapipe_iris" &&
        (webcam.gazeConfidence ?? 0) >= FIXED_ATTENTION_THRESHOLDS.gazeConfidenceMin;
      const gazeAway = gazeReliable ? webcam.gazeAway : false;
      const headOffscreenNow =
        webcam.facePresent &&
        (Math.abs(webcam.headYaw) > FIXED_ATTENTION_THRESHOLDS.gazeYawDegrees ||
          Math.abs(webcam.headPitch) > FIXED_ATTENTION_THRESHOLDS.gazePitchDegrees ||
          gazeAway);
      const headDownNow =
        webcam.facePresent &&
        webcam.headPitch > FIXED_ATTENTION_THRESHOLDS.headDownPitchDegrees;
      const distractionSignal = headOffscreenNow || headDownNow;

      if (distractionSignal) {
        this.consecutiveHeadOffscreenSeconds += this.settings.sampleIntervalMs / 1000;
      } else {
        this.consecutiveHeadOffscreenSeconds = 0;
        this.autoHeadSnapshotArmed = true;
      }

      if (
        distractionSignal &&
        this.autoHeadSnapshotArmed &&
        this.consecutiveHeadOffscreenSeconds >=
          FIXED_ATTENTION_THRESHOLDS.webcamSnapshotLeadSeconds
      ) {
        this.pendingWebcamSnapshotCapture = true;
        this.autoHeadSnapshotArmed = false;
      }

      if (this.pendingWebcamSnapshotCapture) {
        const manualSnapshot = this.attention.captureSnapshotDataUrl();
        if (manualSnapshot) {
          webcam = {
            ...webcam,
            snapshotDataUrl: manualSnapshot
          };
        }
        this.pendingWebcamSnapshotCapture = false;
      }
    }

    let screen: ScreenMetrics = DEFAULT_SCREEN;
    if (this.settings.enableScreenCapture && this.screenReady) {
      const gazePointForCrop =
        typeof webcam.gazeScreenX === "number" && typeof webcam.gazeScreenY === "number"
          ? {
              x: webcam.gazeScreenX,
              y: webcam.gazeScreenY,
              confidence: webcam.gazeConfidence
            }
          : {
              x: 0.5,
              y: 0.5,
              confidence: 0
            };

      try {
        screen = await this.screenCapture.sample(this.settings, {
          includeScreenshot: this.settings.saveScreenshotsOnTriggers,
          forceContextExtraction: this.currentState === "STUCK" || this.manualHelpRequested,
          gazePoint: gazePointForCrop,
          includeGazeCrop: true
        });
      } catch {
        this.screenReady = false;
        screen = DEFAULT_SCREEN;
      }
    }

    let mic: MicMetrics = DEFAULT_MIC;
    if (this.settings.enableMic && this.micReady) {
      mic = this.mic.consumeWindow(this.settings.sampleIntervalMs);
      if (this.pendingAudioClipCapture && this.settings.recordAudioClipsOnStuck) {
        this.pendingAudioClipCapture = false;
        mic.clipDataUrl = await this.mic.captureClip(2500);
      }
    }

    const metrics: MetricsEvent = {
      ts,
      interactionActive,
      screen,
      webcam,
      mic,
      manualHelpRequested: this.manualHelpRequested,
      demoMode: false
    };

    console.log(
      `[screen] ts=${new Date(ts).toISOString()} hash=${metrics.screen.screenHash} change=${metrics.screen.changeScore.toFixed(3)} stable=${metrics.screen.screenStableSeconds.toFixed(1)}s`
    );

    if (
      typeof metrics.screen.gazePixelX === "number" &&
      typeof metrics.screen.gazePixelY === "number"
    ) {
      console.log(
        `[gaze] ts=${new Date(ts).toISOString()} source=${metrics.webcam.gazeModelSource ?? "none"} screen=(${metrics.screen.gazePixelX},${metrics.screen.gazePixelY}) norm=(${(metrics.screen.gazeScreenX ?? 0).toFixed(3)},${(metrics.screen.gazeScreenY ?? 0).toFixed(3)}) iris=(${(metrics.webcam.irisCenterX ?? -1).toFixed(3)},${(metrics.webcam.irisCenterY ?? -1).toFixed(3)}) conf=${(metrics.screen.gazeConfidence ?? 0).toFixed(2)}`
      );
    } else if (
      typeof metrics.webcam.gazeScreenX === "number" &&
      typeof metrics.webcam.gazeScreenY === "number"
    ) {
      console.log(
        `[gaze] ts=${new Date(ts).toISOString()} source=${metrics.webcam.gazeModelSource ?? "none"} webcam-norm=(${metrics.webcam.gazeScreenX.toFixed(3)},${metrics.webcam.gazeScreenY.toFixed(3)}) iris=(${(metrics.webcam.irisCenterX ?? -1).toFixed(3)},${(metrics.webcam.irisCenterY ?? -1).toFixed(3)}) conf=${(metrics.webcam.gazeConfidence ?? 0).toFixed(2)} screen-capture-unavailable`
      );
    } else {
      console.log(`[gaze] ts=${new Date(ts).toISOString()} unavailable`);
    }

    if (metrics.screen.ocrText) {
      console.log(
        `[ocr] ts=${new Date(ts).toISOString()} text="${metrics.screen.ocrText.slice(0, 140)}"`
      );
    } else if (metrics.screen.ocrStatus && metrics.screen.ocrStatus !== "ready") {
      const suffix = metrics.screen.ocrError ? ` error=${metrics.screen.ocrError}` : "";
      console.log(
        `[ocr] ts=${new Date(ts).toISOString()} status=${metrics.screen.ocrStatus}${suffix}`
      );
    }

    this.onMetrics(metrics);
    this.manualHelpRequested = false;
  }

  private generateDemoMetrics(): MetricsEvent {
    if (!this.settings) {
      throw new Error("Settings missing in demo mode");
    }

    this.demoTick += 1;

    const phase = this.demoTick % 24;
    const ts = Date.now();

    const inDistractedPhase = phase >= 8 && phase < 14;
    const inStuckPhase = phase >= 14 && phase < 22;

    const screenStableSeconds = inStuckPhase ? (phase - 14) * (this.settings.sampleIntervalMs / 1000) + 20 : 2;

    const metrics: MetricsEvent = {
      ts,
      interactionActive: !inStuckPhase,
      manualHelpRequested: false,
      demoMode: true,
      screen: {
        screenHash: inStuckPhase ? "stable-demo" : `demo-${phase}`,
        changeScore: inStuckPhase ? 0.01 : 0.4,
        screenStableSeconds,
        pageChanged: !inStuckPhase,
        contextText: inStuckPhase ? "Demo stuck context: recursion tree explanation" : undefined,
        windowTitle: "Demo Study Window"
      },
      webcam: {
        facePresent: true,
        headYaw: inDistractedPhase ? 32 : 4,
        headPitch: inDistractedPhase ? 26 : 6,
        gazeCentered: !inDistractedPhase,
        gazeAway: inDistractedPhase,
        gazeScreenX: inDistractedPhase ? 0.82 : 0.52,
        gazeScreenY: inDistractedPhase ? 0.25 : 0.5,
        gazeConfidence: 0.8,
        blinkRate: 12
      },
      mic: {
        speechActive: inDistractedPhase,
        speechSeconds: inDistractedPhase ? 1.4 : 0.2,
        avgEnergy: inDistractedPhase ? 0.05 : 0.01,
        singingLike: inDistractedPhase
      }
    };

    return metrics;
  }

  private attachInteractionListeners(): void {
    window.addEventListener("mousemove", this.interactionListener, { passive: true });
    window.addEventListener("mousedown", this.interactionListener, { passive: true });
    window.addEventListener("keydown", this.interactionListener);
    window.addEventListener("scroll", this.interactionListener, { passive: true });
  }

  private detachInteractionListeners(): void {
    window.removeEventListener("mousemove", this.interactionListener);
    window.removeEventListener("mousedown", this.interactionListener);
    window.removeEventListener("keydown", this.interactionListener);
    window.removeEventListener("scroll", this.interactionListener);
  }
}
