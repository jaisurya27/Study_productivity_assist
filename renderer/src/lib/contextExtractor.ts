export type OcrStatus = "disabled" | "loading" | "ready" | "no_text" | "error";

export interface OcrExtractionResult {
  text?: string;
  status: OcrStatus;
  error?: string;
}

export interface ContextExtractor {
  name: string;
  extract(canvas: HTMLCanvasElement): Promise<OcrExtractionResult>;
}

export class HeuristicContextExtractor implements ContextExtractor {
  name = "heuristic";

  async extract(): Promise<OcrExtractionResult> {
    return {
      status: "disabled"
    };
  }
}

export class OptionalTesseractExtractor implements ContextExtractor {
  name = "tesseract-cdn";
  private workerPromise: Promise<any | null> | null = null;
  private queueInFlight = false;
  private pendingCanvas: HTMLCanvasElement | null = null;
  private lastOcrText: string | undefined;
  private loggedLoadFailure = false;
  private loggedReady = false;
  private lastStatus: OcrStatus = "loading";
  private lastError: string | undefined;

  async extract(canvas: HTMLCanvasElement): Promise<OcrExtractionResult> {
    this.pendingCanvas = this.prepareForOcr(canvas);
    void this.pumpQueue();
    return {
      text: this.lastOcrText,
      status: this.lastStatus,
      error: this.lastError
    };
  }

  private async pumpQueue(): Promise<void> {
    if (this.queueInFlight) {
      return;
    }

    this.queueInFlight = true;
    try {
      while (this.pendingCanvas) {
        const nextCanvas = this.pendingCanvas;
        this.pendingCanvas = null;

        const worker = await this.getWorker();
        if (!worker) {
          continue;
        }

        try {
          this.lastStatus = "loading";
          const result = await worker.recognize(nextCanvas);
          const text = normalizeOcrText(result?.data?.text);
          if (text) {
            this.lastOcrText = text;
            this.lastStatus = "ready";
          } else {
            this.lastStatus = "no_text";
          }
        } catch (error) {
          this.lastStatus = "error";
          this.lastError = stringifyError(error);
          console.warn("[ocr] recognition failed", error);
        }
      }
    } finally {
      this.queueInFlight = false;
    }
  }

  private async getWorker(): Promise<any | null> {
    if (!this.workerPromise) {
      this.workerPromise = this.createWorker();
    }

    return this.workerPromise;
  }

  private async createWorker(): Promise<any | null> {
    try {
      const tesseractModuleUrl =
        "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js";
      const tesseract = (await import(/* @vite-ignore */ tesseractModuleUrl)) as any;
      if (!tesseract?.createWorker) {
        const fallback = await this.loadTesseractFromScriptTag();
        if (!fallback?.createWorker) {
          throw new Error("createWorker not available in tesseract module");
        }
        const worker = await fallback.createWorker("eng", 1);
        this.lastStatus = "ready";
        this.lastError = undefined;
        if (!this.loggedReady) {
          this.loggedReady = true;
          console.log("[ocr] tesseract worker initialized (script fallback)");
        }
        return worker;
      }

      const worker = await tesseract.createWorker("eng", 1);
      this.lastStatus = "ready";
      this.lastError = undefined;
      if (!this.loggedReady) {
        this.loggedReady = true;
        console.log("[ocr] tesseract worker initialized");
      }
      return worker;
    } catch (error) {
      this.lastStatus = "error";
      this.lastError = stringifyError(error);
      if (!this.loggedLoadFailure) {
        this.loggedLoadFailure = true;
        console.warn(
          "[ocr] failed to load Tesseract from CDN. OCR disabled until reload.",
          error
        );
      }
      return null;
    }
  }

  private async loadTesseractFromScriptTag(): Promise<any | null> {
    const globalTesseract = (window as any).Tesseract;
    if (globalTesseract?.createWorker) {
      return globalTesseract;
    }

    await new Promise<void>((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>(
        "script[data-ocr='tesseract-js']"
      );
      if (existing) {
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error("tesseract script load error")), {
          once: true
        });
        return;
      }

      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
      script.async = true;
      script.dataset.ocr = "tesseract-js";
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("tesseract script load error"));
      document.head.appendChild(script);
    });

    const loaded = (window as any).Tesseract;
    return loaded?.createWorker ? loaded : null;
  }

  private prepareForOcr(source: HTMLCanvasElement): HTMLCanvasElement {
    const maxWidth = 960;
    const maxHeight = 560;
    const scale = Math.min(maxWidth / source.width, maxHeight / source.height, 1);
    const targetWidth = Math.max(1, Math.round(source.width * scale));
    const targetHeight = Math.max(1, Math.round(source.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return source;
    }

    ctx.filter = "grayscale(100%) contrast(145%) brightness(108%)";
    ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
    ctx.filter = "none";
    return canvas;
  }
}

export const createContextExtractor = (): ContextExtractor => {
  return new OptionalTesseractExtractor();
};

const normalizeOcrText = (raw: string | undefined): string | undefined => {
  if (!raw) {
    return undefined;
  }

  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length < 8) {
    return undefined;
  }

  return collapsed.slice(0, 600);
};

const stringifyError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
};
