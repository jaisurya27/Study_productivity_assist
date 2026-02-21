import type { MicMetrics } from "@shared/types";

interface EnergySample {
  ts: number;
  energy: number;
  speech: boolean;
}

export class MicAnalyzer {
  private stream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private dataArray: Uint8Array | null = null;
  private intervalId: number | null = null;
  private samples: EnergySample[] = [];
  private noiseFloor = 0.005;

  async start(): Promise<void> {
    if (this.stream) {
      return;
    }

    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    this.audioContext = new AudioContext();
    const source = this.audioContext.createMediaStreamSource(this.stream);
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 2048;
    this.dataArray = new Uint8Array(this.analyser.fftSize);

    source.connect(this.analyser);

    this.intervalId = window.setInterval(() => {
      this.sampleEnergy();
    }, 100);
  }

  stop(): void {
    if (this.intervalId) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
    }

    void this.audioContext?.close();

    this.stream = null;
    this.audioContext = null;
    this.analyser = null;
    this.dataArray = null;
    this.samples = [];
    this.noiseFloor = 0.005;
  }

  consumeWindow(windowMs: number): MicMetrics {
    const cutoff = Date.now() - windowMs;
    const relevant = this.samples.filter((sample) => sample.ts >= cutoff);

    if (!relevant.length) {
      return {
        speechActive: false,
        speechSeconds: 0,
        avgEnergy: 0,
        singingLike: false
      };
    }

    const intervalSeconds = 0.1;
    const speechSeconds = relevant.reduce((acc, sample) => {
      return sample.speech ? acc + intervalSeconds : acc;
    }, 0);

    const avgEnergy =
      relevant.reduce((acc, sample) => acc + sample.energy, 0) / Math.max(1, relevant.length);

    const windowSeconds = windowMs / 1000;
    const speechActive = speechSeconds >= 0.25;
    const singingLike = speechSeconds > windowSeconds * 0.75 && avgEnergy > 0.03;

    return {
      speechActive,
      speechSeconds,
      avgEnergy,
      singingLike
    };
  }

  async captureClip(durationMs = 2500): Promise<string | undefined> {
    if (!this.stream || !("MediaRecorder" in window)) {
      return undefined;
    }

    const mimeType = MediaRecorder.isTypeSupported("audio/webm")
      ? "audio/webm"
      : MediaRecorder.isTypeSupported("audio/ogg")
        ? "audio/ogg"
        : "";

    if (!mimeType) {
      return undefined;
    }

    const recorder = new MediaRecorder(this.stream, { mimeType });
    const chunks: BlobPart[] = [];

    return new Promise((resolve) => {
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunks.push(event.data);
        }
      };

      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: mimeType });
        const reader = new FileReader();
        reader.onloadend = () => {
          resolve(typeof reader.result === "string" ? reader.result : undefined);
        };
        reader.readAsDataURL(blob);
      };

      recorder.start();
      window.setTimeout(() => {
        recorder.stop();
      }, durationMs);
    });
  }

  private sampleEnergy(): void {
    if (!this.analyser || !this.dataArray) {
      return;
    }

    this.analyser.getByteTimeDomainData(this.dataArray);

    let sumSquares = 0;
    for (let i = 0; i < this.dataArray.length; i += 1) {
      const normalized = (this.dataArray[i] - 128) / 128;
      sumSquares += normalized * normalized;
    }

    const energy = Math.sqrt(sumSquares / this.dataArray.length);

    const noiseCandidate = Math.min(this.noiseFloor, energy);
    this.noiseFloor = this.noiseFloor * 0.95 + noiseCandidate * 0.05;

    const threshold = Math.max(0.015, this.noiseFloor * 2.5);
    const speech = energy > threshold;

    this.samples.push({
      ts: Date.now(),
      energy,
      speech
    });

    const retentionCutoff = Date.now() - 120_000;
    this.samples = this.samples.filter((sample) => sample.ts >= retentionCutoff);
  }
}
