import type { AppSettings, WebcamMetrics } from "@shared/types";

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const clamp11 = (value: number): number => Math.max(-1, Math.min(1, value));
const average = (values: number[]): number => {
  if (!values.length) {
    return 0;
  }
  return values.reduce((acc, value) => acc + value, 0) / values.length;
};

const edgeBoostDeviation = (deviation: number): number => {
  const normalized = clamp11(deviation);
  const boosted = normalized * (1 + 0.9 * Math.abs(normalized));
  return clamp11(boosted);
};

const IRIS_X_GAIN = 1.32;
const IRIS_Y_GAIN = 1.26;
const IRIS_X_OFFSET = -0.01;
const IRIS_Y_OFFSET = 0;
const IRIS_HEAD_BLEND_DIVISOR = 260;
const GAZE_OFFSCREEN_MARGIN = 0.06;
const GAZE_SMOOTH_MIN = -0.35;
const GAZE_SMOOTH_MAX = 1.35;

const DEFAULT_METRICS: WebcamMetrics = {
  facePresent: false,
  headYaw: 0,
  headPitch: 0,
  gazeCentered: true,
  gazeAway: false,
  gazeModelSource: "none",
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
  private smoothedGazeX: number | null = null;
  private smoothedGazeY: number | null = null;
  private baselineYaw: number | null = null;
  private baselinePitch: number | null = null;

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
    this.smoothedGazeX = null;
    this.smoothedGazeY = null;
    this.baselineYaw = null;
    this.baselinePitch = null;
  }

  getLatest(): WebcamMetrics {
    return this.latest;
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  captureSnapshotDataUrl(): string | undefined {
    if (!this.stream || this.video.videoWidth === 0 || this.video.videoHeight === 0) {
      return undefined;
    }

    const canvas = document.createElement("canvas");
    canvas.width = this.video.videoWidth;
    canvas.height = this.video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return undefined;
    }

    ctx.drawImage(this.video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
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
            gazeScreenX: 0.5,
            gazeScreenY: 0.5,
            gazeConfidence: 0.1,
            gazeModelSource: "face_detector_fallback",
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

    const rawYaw = ((nose.x - eyeMidX) / eyeDistance) * 45;
    const rawPitch = ((nose.y - eyeMidY) / eyeDistance) * 55;

    if (this.baselineYaw === null || this.baselinePitch === null) {
      this.baselineYaw = rawYaw;
      this.baselinePitch = rawPitch;
    } else {
      // Slowly adapt baseline to camera placement drift; preserves relative head movement.
      const adapt = 0.005;
      this.baselineYaw = this.baselineYaw * (1 - adapt) + rawYaw * adapt;
      this.baselinePitch = this.baselinePitch * (1 - adapt) + rawPitch * adapt;
    }

    const yaw = rawYaw - (this.baselineYaw ?? 0);
    const pitch = rawPitch - (this.baselinePitch ?? 0);

    const leftTop = landmarks[159];
    const leftBottom = landmarks[145];
    const rightTop = landmarks[386];
    const rightBottom = landmarks[374];
    const leftInner = landmarks[133];
    const rightInner = landmarks[362];
    const leftIris = this.averageLandmarks(landmarks, [468, 469, 470, 471, 472]);
    const rightIris = this.averageLandmarks(landmarks, [473, 474, 475, 476, 477]);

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

    const gazeFromHeadX = 0.5 + yaw / 90;
    const gazeFromHeadY = 0.5 + pitch / 90;

    let rawGazeX = gazeFromHeadX;
    let rawGazeY = gazeFromHeadY;
    let gazeScreenX = clamp01(gazeFromHeadX);
    let gazeScreenY = clamp01(gazeFromHeadY);
    let gazeConfidence = 0.35;
    let gazeModelSource: WebcamMetrics["gazeModelSource"] = "head_pose_fallback";
    let irisCenterX: number | undefined;
    let irisCenterY: number | undefined;

    if (
      leftIris &&
      rightIris &&
      leftInner &&
      rightInner &&
      leftTop &&
      leftBottom &&
      rightTop &&
      rightBottom
    ) {
      const leftHorizontal = Math.max(0.0001, Math.abs(leftInner.x - leftEye.x));
      const rightHorizontal = Math.max(0.0001, Math.abs(rightEye.x - rightInner.x));
      const leftVertical = Math.max(0.0001, Math.abs(leftBottom.y - leftTop.y));
      const rightVertical = Math.max(0.0001, Math.abs(rightBottom.y - rightTop.y));

      const leftEyeNormX = (leftIris.x - Math.min(leftEye.x, leftInner.x)) / leftHorizontal;
      const rightEyeNormX = (rightIris.x - Math.min(rightInner.x, rightEye.x)) / rightHorizontal;
      const leftEyeNormY = (leftIris.y - Math.min(leftTop.y, leftBottom.y)) / leftVertical;
      const rightEyeNormY = (rightIris.y - Math.min(rightTop.y, rightBottom.y)) / rightVertical;

      const irisDeviationX = (average([leftEyeNormX, rightEyeNormX]) - 0.5) * 2;
      const irisDeviationY = (average([leftEyeNormY, rightEyeNormY]) - 0.5) * 2;
      const boostedDeviationX = edgeBoostDeviation(irisDeviationX);
      const boostedDeviationY = edgeBoostDeviation(irisDeviationY);

      irisCenterX = average([leftIris.x, rightIris.x]);
      irisCenterY = average([leftIris.y, rightIris.y]);

      rawGazeX =
        0.5 + boostedDeviationX * IRIS_X_GAIN + yaw / IRIS_HEAD_BLEND_DIVISOR + IRIS_X_OFFSET;
      rawGazeY =
        0.5 + boostedDeviationY * IRIS_Y_GAIN + pitch / IRIS_HEAD_BLEND_DIVISOR + IRIS_Y_OFFSET;
      gazeScreenX = clamp01(rawGazeX);
      gazeScreenY = clamp01(rawGazeY);
      gazeConfidence = 0.8;
      gazeModelSource = "mediapipe_iris";
    }

    if (this.smoothedGazeX === null || this.smoothedGazeY === null) {
      this.smoothedGazeX = rawGazeX;
      this.smoothedGazeY = rawGazeY;
    } else {
      const smoothing = 0.62;
      const nextSmoothedX = this.smoothedGazeX * (1 - smoothing) + rawGazeX * smoothing;
      const nextSmoothedY = this.smoothedGazeY * (1 - smoothing) + rawGazeY * smoothing;
      this.smoothedGazeX = Math.max(GAZE_SMOOTH_MIN, Math.min(GAZE_SMOOTH_MAX, nextSmoothedX));
      this.smoothedGazeY = Math.max(GAZE_SMOOTH_MIN, Math.min(GAZE_SMOOTH_MAX, nextSmoothedY));
    }

    const smoothedRawX = this.smoothedGazeX ?? rawGazeX;
    const smoothedRawY = this.smoothedGazeY ?? rawGazeY;
    gazeScreenX = clamp01(smoothedRawX);
    gazeScreenY = clamp01(smoothedRawY);

    const gazeInsideScreen =
      smoothedRawX >= -GAZE_OFFSCREEN_MARGIN &&
      smoothedRawX <= 1 + GAZE_OFFSCREEN_MARGIN &&
      smoothedRawY >= -GAZE_OFFSCREEN_MARGIN &&
      smoothedRawY <= 1 + GAZE_OFFSCREEN_MARGIN;
    const gazeCentered = gazeInsideScreen;

    return {
      facePresent: true,
      headYaw: yaw,
      headPitch: pitch,
      gazeCentered,
      gazeAway: !gazeInsideScreen,
      gazeScreenX,
      gazeScreenY,
      gazeConfidence,
      gazeModelSource,
      irisCenterX,
      irisCenterY,
      blinkRate
    };
  }

  private averageLandmarks(
    landmarks: Array<{ x: number; y: number; z?: number }>,
    indices: number[]
  ): { x: number; y: number } | undefined {
    const points = indices
      .map((index) => landmarks[index])
      .filter((point): point is { x: number; y: number } => Boolean(point));

    if (points.length !== indices.length) {
      return undefined;
    }

    return {
      x: average(points.map((point) => point.x)),
      y: average(points.map((point) => point.y))
    };
  }
}
