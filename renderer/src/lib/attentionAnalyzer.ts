import type { AppSettings, WebcamMetrics } from "@shared/types";

const DEFAULT_METRICS: WebcamMetrics = {
  facePresent: false,
  headYaw: 0,
  headPitch: 0,
  gazeCentered: true,
  gazeAway: false,
  blinkRate: 0
};

export class AttentionAnalyzer {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement;
  private intervalId: number | null = null;
  private landmarker: any = null;
  private faceDetector: any = null;
  private latest: WebcamMetrics = DEFAULT_METRICS;
  private lastEyeClosed = false;
  private blinkTimestamps: number[] = [];

  constructor() {
    this.video = document.createElement("video");
    this.video.autoplay = true;
    this.video.muted = true;
    this.video.playsInline = true;
  }

  async start(settings: AppSettings): Promise<void> {
    if (this.stream) {
      return;
    }

    this.stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    this.video.srcObject = this.stream;
    await this.video.play();

    await this.initDetectors();

    const intervalMs = Math.max(100, Math.floor(1000 / Math.max(1, settings.attentionFps)));
    this.intervalId = window.setInterval(() => {
      void this.analyzeFrame(settings);
    }, intervalMs);
  }

  stop(): void {
    if (this.intervalId) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
    }

    this.stream = null;
    this.latest = DEFAULT_METRICS;
    this.lastEyeClosed = false;
    this.blinkTimestamps = [];
  }

  getLatest(): WebcamMetrics {
    return this.latest;
  }

  private async initDetectors(): Promise<void> {
    try {
      const tasksVision = await import("@mediapipe/tasks-vision");
      const resolver = await tasksVision.FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm"
      );

      this.landmarker = await tasksVision.FaceLandmarker.createFromOptions(resolver, {
        baseOptions: {
          modelAssetPath:
            "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task"
        },
        runningMode: "VIDEO",
        numFaces: 1,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false
      });
      return;
    } catch {
      this.landmarker = null;
    }

    const FaceDetectorCtor = (window as any).FaceDetector;
    if (FaceDetectorCtor) {
      this.faceDetector = new FaceDetectorCtor({ fastMode: true, maxDetectedFaces: 1 });
    }
  }

  private async analyzeFrame(settings: AppSettings): Promise<void> {
    if (!this.stream || this.video.videoWidth === 0 || this.video.videoHeight === 0) {
      return;
    }

    if (this.landmarker) {
      const result = this.landmarker.detectForVideo(this.video, performance.now());
      const landmarks = result?.faceLandmarks?.[0] as Array<{ x: number; y: number; z?: number }> | undefined;

      if (landmarks?.length) {
        this.latest = this.estimateFromLandmarks(landmarks, settings);
        return;
      }

      this.latest = DEFAULT_METRICS;
      return;
    }

    if (this.faceDetector) {
      try {
        const faces = await this.faceDetector.detect(this.video);
        if (faces.length > 0) {
          this.latest = {
            facePresent: true,
            headYaw: 0,
            headPitch: 0,
            gazeCentered: true,
            gazeAway: false,
            blinkRate: this.blinkTimestamps.length
          };
        } else {
          this.latest = DEFAULT_METRICS;
        }
      } catch {
        this.latest = DEFAULT_METRICS;
      }
    }
  }

  private estimateFromLandmarks(
    landmarks: Array<{ x: number; y: number; z?: number }>,
    settings: AppSettings
  ): WebcamMetrics {
    const leftEye = landmarks[33];
    const rightEye = landmarks[263];
    const nose = landmarks[1];

    if (!leftEye || !rightEye || !nose) {
      return DEFAULT_METRICS;
    }

    const eyeDistance = Math.max(0.001, Math.abs(rightEye.x - leftEye.x));
    const eyeMidX = (leftEye.x + rightEye.x) / 2;
    const eyeMidY = (leftEye.y + rightEye.y) / 2;

    const yaw = ((nose.x - eyeMidX) / eyeDistance) * 45;
    const pitch = ((nose.y - eyeMidY) / eyeDistance) * 55;

    const gazeCentered =
      Math.abs(yaw) <= settings.thresholds.gazeYawDegrees &&
      Math.abs(pitch) <= settings.thresholds.gazePitchDegrees;

    const leftTop = landmarks[159];
    const leftBottom = landmarks[145];
    const rightTop = landmarks[386];
    const rightBottom = landmarks[374];

    let blinkRate = this.blinkTimestamps.length;

    if (leftTop && leftBottom && rightTop && rightBottom) {
      const eyelidOpen =
        (Math.abs(leftTop.y - leftBottom.y) + Math.abs(rightTop.y - rightBottom.y)) /
        (2 * eyeDistance);
      const isEyeClosed = eyelidOpen < 0.055;

      if (isEyeClosed && !this.lastEyeClosed) {
        this.blinkTimestamps.push(Date.now());
      }

      this.lastEyeClosed = isEyeClosed;
      const cutoff = Date.now() - 60_000;
      this.blinkTimestamps = this.blinkTimestamps.filter((ts) => ts >= cutoff);
      blinkRate = this.blinkTimestamps.length;
    }

    return {
      facePresent: true,
      headYaw: yaw,
      headPitch: pitch,
      gazeCentered,
      gazeAway: !gazeCentered,
      blinkRate
    };
  }
}
