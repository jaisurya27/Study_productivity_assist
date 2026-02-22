import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_SETTINGS } from "@shared/constants";
import type {
  AppSettings,
  AssistSuggestion,
  FocusState,
  MainAction,
  MetricsEvent,
  ReportData,
  SessionRecord,
  SessionStatus,
  StateSnapshot
} from "@shared/types";
import { AssistPopup } from "./components/AssistPopup";
import { FocusMeter } from "./components/FocusMeter";
import { ReportView } from "./components/ReportView";
import { SettingsView } from "./components/SettingsView";
import { CaptureEngine } from "./lib/captureEngine";

type ViewName = "dashboard" | "settings" | "report";

const parseHashView = (): ViewName => {
  const hash = window.location.hash.replace(/^#\/?/, "");
  if (hash === "settings" || hash === "report") {
    return hash;
  }
  return "dashboard";
};

const DEFAULT_STATUS: SessionStatus = {
  running: false,
  sessionId: null,
  state: "FOCUSED"
};

export default function App() {
  const [view, setView] = useState<ViewName>(parseHashView());
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [status, setStatus] = useState<SessionStatus>(DEFAULT_STATUS);
  const [state, setState] = useState<FocusState>("FOCUSED");
  const [snapshot, setSnapshot] = useState<StateSnapshot | undefined>();
  const [lastMetrics, setLastMetrics] = useState<MetricsEvent | null>(null);
  const [history, setHistory] = useState<SessionRecord[]>([]);
  const [report, setReport] = useState<ReportData | null>(null);
  const [assistOpen, setAssistOpen] = useState(false);
  const [assistSuggestion, setAssistSuggestion] = useState<AssistSuggestion | null>(null);
  const [focusPromptMessage, setFocusPromptMessage] = useState<string | null>(null);
  const webcamPreviewRef = useRef<HTMLVideoElement | null>(null);

  const statusRef = useRef(status);
  const settingsRef = useRef(settings);
  const lastMetricsRef = useRef<MetricsEvent | null>(null);

  const captureEngineRef = useRef<CaptureEngine | null>(null);

  if (!captureEngineRef.current) {
    captureEngineRef.current = new CaptureEngine((metrics) => {
      setLastMetrics(metrics);
      window.studyApi.sendMetricsEvent(metrics);
    });
  }

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    lastMetricsRef.current = lastMetrics;
  }, [lastMetrics]);

  useEffect(() => {
    const onHashChange = () => setView(parseHashView());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    const attachPreview = () => {
      const video = webcamPreviewRef.current;
      if (!video) {
        return;
      }

      const stream = captureEngineRef.current?.getWebcamPreviewStream() ?? null;
      if (stream && video.srcObject !== stream) {
        video.srcObject = stream;
        void video.play().catch(() => undefined);
      }

      if (!stream && video.srcObject) {
        video.srcObject = null;
      }
    };

    attachPreview();
    const id = window.setInterval(attachPreview, 500);
    return () => window.clearInterval(id);
  }, [status.running, settings.enableWebcam]);

  useEffect(() => {
    window.location.hash = `/${view}`;
  }, [view]);

  useEffect(() => {
    const initialize = async () => {
      const [loadedSettings, loadedStatus, loadedHistory] = await Promise.all([
        window.studyApi.getSettings(),
        window.studyApi.getSessionStatus(),
        window.studyApi.getHistory(20)
      ]);

      setSettings(loadedSettings);
      setStatus(loadedStatus);
      setState(loadedStatus.state);
      setHistory(loadedHistory);

      if (loadedStatus.running) {
        await captureEngineRef.current?.start(loadedSettings);
      }
    };

    void initialize();
  }, []);

  const refreshAssist = useCallback(async (rawText: string) => {
    const suggestion = await window.studyApi.generateAssist({
      rawText,
      contextText: lastMetricsRef.current?.screen.contextText
    });
    setAssistSuggestion(suggestion);
  }, []);

  const playNudgeTone = useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) {
        return;
      }

      const context = new AudioCtx();
      const oscillator = context.createOscillator();
      const gain = context.createGain();

      oscillator.type = "sine";
      oscillator.frequency.value = 920;
      gain.gain.value = 0.0001;

      oscillator.connect(gain);
      gain.connect(context.destination);

      const now = context.currentTime;
      gain.gain.exponentialRampToValueAtTime(0.12, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
      oscillator.start(now);
      oscillator.stop(now + 0.26);
      window.setTimeout(() => {
        void context.close();
      }, 320);
    } catch {
      // Ignore audio failures and rely on native notification/beep.
    }
  }, []);

  useEffect(() => {
    const onAction = async (action: MainAction) => {
      if (action.type === "update_state") {
        if (action.state) {
          setState(action.state);
          captureEngineRef.current?.setCurrentState(action.state);
        }

        const payload = (action.payload ?? {}) as Record<string, unknown>;

        if (payload.snapshot) {
          setSnapshot(payload.snapshot as StateSnapshot);
        }

        if (typeof payload.running === "boolean") {
          const running = payload.running;
          const sessionId = typeof payload.sessionId === "number" ? payload.sessionId : statusRef.current.sessionId;

          const nextStatus: SessionStatus = {
            running,
            sessionId,
            state: action.state ?? statusRef.current.state,
            startedAt:
              typeof payload.startedAt === "number" ? payload.startedAt : statusRef.current.startedAt
          };

          setStatus(nextStatus);

          if (running && !statusRef.current.running) {
            await captureEngineRef.current?.start(settingsRef.current);
          }

          if (!running && statusRef.current.running) {
            captureEngineRef.current?.stop();
          }
        }

        if (payload.report) {
          setReport(payload.report as ReportData);
          setView("report");
        }
      }

      if (action.type === "show_nudge") {
        const payload = (action.payload ?? {}) as Record<string, unknown>;
        if (payload.captureWebcamSnapshot === true) {
          captureEngineRef.current?.requestWebcamSnapshotCapture();
        }

        playNudgeTone();
        setFocusPromptMessage((payload.message as string) ?? "Focus");
      }

      if (action.type === "show_assist_popup") {
        setAssistOpen(true);
        captureEngineRef.current?.requestManualHelpCapture();
        if (settingsRef.current.recordAudioClipsOnStuck) {
          captureEngineRef.current?.requestAudioClipCapture();
        }
        await refreshAssist("");
      }
    };

    const unsubscribeAction = window.studyApi.onAction((action) => {
      void onAction(action);
    });

    const unsubscribeSettings = window.studyApi.onOpenSettings(() => {
      setView("settings");
    });

    const unsubscribeDashboard = window.studyApi.onOpenDashboard(() => {
      setView("dashboard");
    });

    return () => {
      unsubscribeAction();
      unsubscribeSettings();
      unsubscribeDashboard();
    };
  }, [playNudgeTone, refreshAssist]);

  const startSession = async () => {
    const nextStatus = await window.studyApi.startSession();
    setStatus(nextStatus);
    setState(nextStatus.state);
    await captureEngineRef.current?.start(settingsRef.current);
  };

  const stopSession = async () => {
    const result = await window.studyApi.stopSession();
    setStatus(result.status);
    setState(result.status.state);
    captureEngineRef.current?.stop();

    if (result.report) {
      setReport(result.report);
      setView("report");
    }

    const nextHistory = await window.studyApi.getHistory(20);
    setHistory(nextHistory);
  };

  const saveSettings = async (next: AppSettings) => {
    const saved = await window.studyApi.saveSettings(next);
    setSettings(saved);
    await captureEngineRef.current?.updateSettings(saved);
  };

  const requestManualHelp = async () => {
    captureEngineRef.current?.requestManualHelpCapture();
    setAssistOpen(true);
    await window.studyApi.requestHelp();
    await refreshAssist("");
  };

  const createFlashcard = async (text: string) => {
    if (!status.sessionId) {
      return;
    }

    const trimmed = text.trim();
    const question = `What does this mean? ${trimmed.slice(0, 96)}`;
    const answer = trimmed.slice(0, 180) || "Add your own answer.";

    await window.studyApi.createFlashcard({
      sessionId: status.sessionId,
      question,
      answer
    });

    const refreshed = await window.studyApi.getReport(status.sessionId);
    if (refreshed) {
      setReport(refreshed);
    }
  };

  const openVisualSearch = async (keywords: string[]) => {
    const query = encodeURIComponent(`${keywords.join(" ")} gif explanation`);
    await window.studyApi.openExternal(`https://www.google.com/search?tbm=isch&q=${query}`);
  };

  const acknowledgeFocus = async () => {
    setFocusPromptMessage(null);
    await window.studyApi.acknowledgeFocus();
  };

  const recordingActive = useMemo(() => {
    return (
      status.running &&
      (settings.enableScreenCapture || settings.enableWebcam || settings.enableMic)
    );
  }, [settings, status.running]);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <h1>Productive Assisted Study Tool</h1>
          <p>Local-only orchestration · no remote backend</p>
        </div>
        <div className="topbar-controls">
          <span className={`recording-dot ${recordingActive ? "active" : "inactive"}`}>
            {recordingActive ? "REC" : "IDLE"}
          </span>
          <button type="button" onClick={() => setView("dashboard")}>
            Dashboard
          </button>
          <button type="button" onClick={() => setView("settings")}>Settings</button>
          <button type="button" onClick={() => setView("report")}>Report</button>
          <button type="button" onClick={requestManualHelp}>Need Help</button>
          {!status.running ? (
            <button type="button" className="primary" onClick={startSession}>
              Start Session
            </button>
          ) : (
            <button type="button" className="danger" onClick={stopSession}>
              Stop Session
            </button>
          )}
        </div>
      </header>

      {view === "dashboard" ? (
        <section className="dashboard-grid">
          <FocusMeter state={state} snapshot={snapshot} />

          <section className="panel">
            <h3>Live Metrics (2s cadence)</h3>
            <p>
              Screen hash: <code>{lastMetrics?.screen.screenHash ?? "-"}</code>
            </p>
            <p>
              Screen stable: {lastMetrics?.screen.screenStableSeconds.toFixed(1) ?? "0.0"}s · change score: {lastMetrics?.screen.changeScore.toFixed(2) ?? "0.00"}
            </p>
            <p>
              Face present: {String(lastMetrics?.webcam.facePresent ?? false)} · yaw: {lastMetrics?.webcam.headYaw.toFixed(1) ?? "0.0"} · pitch: {lastMetrics?.webcam.headPitch.toFixed(1) ?? "0.0"}
            </p>
            <p>
              Gaze screen coords:{" "}
              {typeof lastMetrics?.screen.gazePixelX === "number" &&
              typeof lastMetrics?.screen.gazePixelY === "number"
                ? `${lastMetrics.screen.gazePixelX}, ${lastMetrics.screen.gazePixelY}`
                : typeof lastMetrics?.webcam.gazeScreenX === "number" &&
                    typeof lastMetrics?.webcam.gazeScreenY === "number"
                  ? `norm ${lastMetrics.webcam.gazeScreenX.toFixed(3)}, ${lastMetrics.webcam.gazeScreenY.toFixed(3)}`
                  : "(unavailable)"}
            </p>
            <p>
              Speech active: {String(lastMetrics?.mic.speechActive ?? false)} · speech seconds: {lastMetrics?.mic.speechSeconds.toFixed(1) ?? "0.0"}
            </p>
            <p>
              Singing-like: {String(lastMetrics?.mic.singingLike ?? false)}
            </p>
            <p>Latest OCR text: {lastMetrics?.screen.ocrText ?? "(none)"}</p>
            <p>
              OCR status: {lastMetrics?.screen.ocrStatus ?? "(unknown)"}
              {lastMetrics?.screen.ocrError ? ` · ${lastMetrics.screen.ocrError}` : ""}
            </p>
            <p>Latest context text: {lastMetrics?.screen.contextText ?? "(none)"}</p>
          </section>

          <section className="panel webcam-panel">
            <h3>Webcam Tracker</h3>
            <div className="webcam-stage">
              <video ref={webcamPreviewRef} className="webcam-preview" autoPlay muted playsInline />
              {settings.enableWebcam && status.running ? (
                <span
                  className="iris-dot"
                  style={{
                    left: `${Math.max(0, Math.min(1, lastMetrics?.webcam.irisCenterX ?? 0.5)) * 100}%`,
                    top: `${Math.max(0, Math.min(1, lastMetrics?.webcam.irisCenterY ?? 0.5)) * 100}%`
                  }}
                />
              ) : null}
            </div>
            <p className="small-note">
              Source: {lastMetrics?.webcam.gazeModelSource ?? "none"} · gaze away:{" "}
              {String(lastMetrics?.webcam.gazeAway ?? false)}
            </p>
          </section>

          <section className="panel">
            <h3>Session History</h3>
            <ul className="history-list">
              {history.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!session.id) {
                        return;
                      }
                      const selected = await window.studyApi.getReport(session.id);
                      setReport(selected);
                      setView("report");
                    }}
                  >
                    Session #{session.id} · {new Date(session.startTs).toLocaleString()}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </section>
      ) : null}

      {view === "settings" ? (
        <SettingsView
          settings={settings}
          onSave={async (next) => {
            await saveSettings(next);
          }}
        />
      ) : null}

      {view === "report" ? <ReportView report={report} /> : null}

      {settings.enableFocusWidget ? (
        <aside className="focus-widget">
          <span className={`widget-state state-${state.toLowerCase()}`}>{state}</span>
          <span className={`recording-dot ${recordingActive ? "active" : "inactive"}`}>
            {recordingActive ? "REC" : "IDLE"}
          </span>
        </aside>
      ) : null}

      {focusPromptMessage ? (
        <aside className="focus-prompt-overlay">
          <section className="focus-prompt-card">
            <h3>{focusPromptMessage}</h3>
            <p>Bring your head back toward the screen, then press Okay.</p>
            <div className="focus-prompt-actions">
              <button type="button" className="primary" onClick={acknowledgeFocus}>
                Okay
              </button>
            </div>
          </section>
        </aside>
      ) : null}

      <AssistPopup
        open={assistOpen}
        contextText={lastMetrics?.screen.contextText}
        suggestion={assistSuggestion}
        canCreateFlashcard={Boolean(status.sessionId)}
        onClose={() => setAssistOpen(false)}
        onGenerate={refreshAssist}
        onOpenVisual={openVisualSearch}
        onCreateFlashcard={createFlashcard}
      />
    </main>
  );
}
