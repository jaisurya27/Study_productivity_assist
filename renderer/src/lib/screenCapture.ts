import type { AppSettings, ScreenMetrics } from "@shared/types";
import { createContextExtractor } from "./contextExtractor";

interface SampleOptions {
  includeScreenshot: boolean;
  forceContextExtraction: boolean;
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

export class ScreenCaptureService {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement;
  private canvas: HTMLCanvasElement;
  private contextExtractor = createContextExtractor();
  private previousHash: string | null = null;
  private stableSeconds = 0;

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

    const source = await window.studyApi.getDesktopSource();
    if (!source) {
      throw new Error("No desktop source available");
    }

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

    this.stream = await navigator.mediaDevices.getUserMedia(constraints);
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
      contextText = await this.contextExtractor.extract(this.canvas);
      if (!contextText) {
        contextText = `window:${document.title || "unknown"} | pageChanged:${String(pageChanged)}`;
      }
    }

    const screenshotDataUrl = options.includeScreenshot
      ? this.canvas.toDataURL("image/jpeg", 0.72)
      : undefined;

    return {
      screenHash: hash,
      changeScore,
      screenStableSeconds: this.stableSeconds,
      screenshotDataUrl,
      windowTitle: document.title,
      contextText,
      pageChanged
    };
  }
}
