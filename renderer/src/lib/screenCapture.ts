import type { AppSettings, ScreenMetrics } from "@shared/types";
import { createContextExtractor } from "./contextExtractor";

interface SampleOptions {
  includeScreenshot: boolean;
  forceContextExtraction: boolean;
  gazePoint?: {
    x: number;
    y: number;
    confidence?: number;
  };
  includeGazeCrop?: boolean;
}

const computeDHash = (canvas: HTMLCanvasElement): string => {
  const hashWidth = 9;
  const hashHeight = 8;
  const temp = document.createElement("canvas");
  temp.width = hashWidth;
  temp.height = hashHeight;

  const ctx = temp.getContext("2d");
  if (!ctx) {
    return "0".repeat(64);
  }

  ctx.drawImage(canvas, 0, 0, hashWidth, hashHeight);
  const imageData = ctx.getImageData(0, 0, hashWidth, hashHeight).data;

  const luminance = (x: number, y: number): number => {
    const index = (y * hashWidth + x) * 4;
    const r = imageData[index];
    const g = imageData[index + 1];
    const b = imageData[index + 2];
    return 0.299 * r + 0.587 * g + 0.114 * b;
  };

  let bits = "";
  for (let y = 0; y < hashHeight; y += 1) {
    for (let x = 0; x < hashWidth - 1; x += 1) {
      bits += luminance(x, y) > luminance(x + 1, y) ? "1" : "0";
    }
  }

  return bits;
};

const normalizedHammingDistance = (a: string, b: string): number => {
  if (!a.length || !b.length || a.length !== b.length) {
    return 1;
  }

  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      diff += 1;
    }
  }

  return diff / a.length;
};

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const SCREEN_GAZE_X_BIAS = -0.1;
const SCREEN_GAZE_Y_BIAS = 0.05;
const GAZE_CROP_WIDTH = 1320;
const GAZE_CROP_HEIGHT = 820;

export class ScreenCaptureService {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement;
  private canvas: HTMLCanvasElement;
  private ocrExtractor = createContextExtractor();
  private previousHash: string | null = null;
  private stableSeconds = 0;
  private lastOcrText: string | undefined;

  constructor() {
    this.video = document.createElement("video");
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.playsInline = true;

    this.canvas = document.createElement("canvas");
  }

  async start(): Promise<void> {
    if (this.stream) {
      return;
    }

    let stream: MediaStream | null = null;
    let lastError: unknown;

    try {
      const source = await window.studyApi.getDesktopSource();
      if (source) {
        const constraints = {
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: "desktop",
              chromeMediaSourceId: source.id,
              minWidth: 1280,
              maxWidth: 2560,
              minHeight: 720,
              maxHeight: 1600
            }
          }
        } as any;

        stream = await navigator.mediaDevices.getUserMedia(constraints);
      }
    } catch (error) {
      lastError = error;
    }

    if (!stream) {
      try {
        // Fallback path with browser-level picker prompt.
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            frameRate: { ideal: 5, max: 10 }
          },
          audio: false
        });
      } catch (error) {
        lastError = error;
      }
    }

    if (!stream) {
      throw new Error(
        `Unable to start screen capture. Grant screen recording permission. ${String(lastError ?? "")}`
      );
    }

    this.stream = stream;
    this.video.srcObject = this.stream;
    await this.video.play();
  }

  stop(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
    }

    this.stream = null;
    this.previousHash = null;
    this.stableSeconds = 0;
    this.lastOcrText = undefined;
  }

  async sample(settings: AppSettings, options: SampleOptions): Promise<ScreenMetrics> {
    const intervalSeconds = settings.sampleIntervalMs / 1000;

    if (!this.stream || this.video.videoWidth === 0 || this.video.videoHeight === 0) {
      return {
        screenHash: "no-screen",
        changeScore: 0,
        screenStableSeconds: this.stableSeconds,
        pageChanged: false,
        windowTitle: document.title
      };
    }

    this.canvas.width = this.video.videoWidth;
    this.canvas.height = this.video.videoHeight;

    const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return {
        screenHash: "canvas-error",
        changeScore: 1,
        screenStableSeconds: this.stableSeconds,
        pageChanged: true,
        windowTitle: document.title
      };
    }

    ctx.drawImage(this.video, 0, 0, this.canvas.width, this.canvas.height);

    const hash = computeDHash(this.canvas);
    const changeScore = this.previousHash ? normalizedHammingDistance(this.previousHash, hash) : 1;
    const pageChanged = changeScore > settings.thresholds.screenChangeThreshold;
    this.stableSeconds = pageChanged ? 0 : this.stableSeconds + intervalSeconds;
    this.previousHash = hash;

    let contextText: string | undefined;
    if (pageChanged || options.forceContextExtraction) {
      contextText = `window:${document.title || "unknown"} | pageChanged:${String(pageChanged)}`;
    }

    const screenshotDataUrl = options.includeScreenshot
      ? this.canvas.toDataURL("image/jpeg", 0.72)
      : undefined;

    let gazePixelX: number | undefined;
    let gazePixelY: number | undefined;
    let gazeScreenX: number | undefined;
    let gazeScreenY: number | undefined;
    let gazeCropDataUrl: string | undefined;
    let ocrText: string | undefined;
    let ocrStatus: ScreenMetrics["ocrStatus"];
    let ocrError: string | undefined;

    if (options.gazePoint) {
      gazeScreenX = clamp01(options.gazePoint.x + SCREEN_GAZE_X_BIAS);
      gazeScreenY = clamp01(options.gazePoint.y + SCREEN_GAZE_Y_BIAS);
      gazePixelX = Math.round(gazeScreenX * (this.canvas.width - 1));
      gazePixelY = Math.round(gazeScreenY * (this.canvas.height - 1));

      if (options.includeGazeCrop) {
        const cropWidth = Math.min(GAZE_CROP_WIDTH, this.canvas.width);
        const cropHeight = Math.min(GAZE_CROP_HEIGHT, this.canvas.height);
        const startX = Math.max(0, Math.min(this.canvas.width - cropWidth, gazePixelX - Math.floor(cropWidth / 2)));
        const startY = Math.max(0, Math.min(this.canvas.height - cropHeight, gazePixelY - Math.floor(cropHeight / 2)));
        const cropCanvas = document.createElement("canvas");
        cropCanvas.width = cropWidth;
        cropCanvas.height = cropHeight;
        const cropCtx = cropCanvas.getContext("2d");
        if (cropCtx) {
          cropCtx.drawImage(this.canvas, startX, startY, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
          gazeCropDataUrl = cropCanvas.toDataURL("image/jpeg", 0.8);

          const ocrResult = await this.ocrExtractor.extract(cropCanvas);
          ocrStatus = ocrResult.status;
          ocrError = ocrResult.error;
          if (ocrResult.text) {
            this.lastOcrText = ocrResult.text;
          }
          ocrText = this.lastOcrText;
        }
      }
    }

    if (ocrText) {
      contextText = contextText ? `${ocrText} | ${contextText}` : ocrText;
    }

    return {
      screenHash: hash,
      changeScore,
      screenStableSeconds: this.stableSeconds,
      screenshotDataUrl,
      gazeCropDataUrl,
      ocrText,
      ocrStatus,
      ocrError,
      gazePixelX,
      gazePixelY,
      gazeScreenX,
      gazeScreenY,
      gazeConfidence: options.gazePoint?.confidence,
      windowTitle: document.title,
      contextText,
      pageChanged
    };
  }
}
