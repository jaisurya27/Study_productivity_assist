import { useEffect, useState } from "react";
import type { AppSettings } from "@shared/types";

interface SettingsViewProps {
  settings: AppSettings;
  onSave: (next: AppSettings) => Promise<void>;
}

export const SettingsView = ({ settings, onSave }: SettingsViewProps) => {
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const updateThreshold = (key: keyof AppSettings["thresholds"], value: number) => {
    setDraft((prev) => ({
      ...prev,
      thresholds: {
        ...prev.thresholds,
        [key]: value
      }
    }));
  };

  return (
    <section className="panel settings-grid">
      <div className="panel-header">
        <h3>Settings</h3>
      </div>

      <div className="grid-two">
        <label>
          <input
            type="checkbox"
            checked={draft.enableScreenCapture}
            onChange={(event) => update("enableScreenCapture", event.target.checked)}
          />
          Enable screen capture
        </label>

        <label>
          <input
            type="checkbox"
            checked={draft.enableWebcam}
            onChange={(event) => update("enableWebcam", event.target.checked)}
          />
          Enable webcam analysis
        </label>

        <label>
          <input
            type="checkbox"
            checked={draft.enableMic}
            onChange={(event) => update("enableMic", event.target.checked)}
          />
          Enable microphone VAD
        </label>

        <label>
          <input
            type="checkbox"
            checked={draft.enableNudges}
            onChange={(event) => update("enableNudges", event.target.checked)}
          />
          Enable nudges
        </label>

        <label>
          <input
            type="checkbox"
            checked={draft.saveScreenshotsOnTriggers}
            onChange={(event) => update("saveScreenshotsOnTriggers", event.target.checked)}
          />
          Save screenshots on triggers
        </label>

        <label>
          <input
            type="checkbox"
            checked={draft.recordAudioClipsOnStuck}
            onChange={(event) => update("recordAudioClipsOnStuck", event.target.checked)}
          />
          Record short clips on STUCK
        </label>

        <label>
          <input
            type="checkbox"
            checked={draft.enableFocusWidget}
            onChange={(event) => update("enableFocusWidget", event.target.checked)}
          />
          Show mini focus widget
        </label>

        <label>
          <input
            type="checkbox"
            checked={draft.enableDemoMode}
            onChange={(event) => update("enableDemoMode", event.target.checked)}
          />
          Demo mode (simulated streams)
        </label>
      </div>

      <div className="grid-two numeric-grid">
        <label>
          Sample interval (ms)
          <input
            type="number"
            min={1000}
            step={500}
            value={draft.sampleIntervalMs}
            onChange={(event) => update("sampleIntervalMs", Number(event.target.value))}
          />
        </label>

        <label>
          Attention FPS
          <input
            type="number"
            min={3}
            max={15}
            value={draft.attentionFps}
            onChange={(event) => update("attentionFps", Number(event.target.value))}
          />
        </label>

        <label>
          Assist cooldown (ms)
          <input
            type="number"
            min={5000}
            step={1000}
            value={draft.assistCooldownMs}
            onChange={(event) => update("assistCooldownMs", Number(event.target.value))}
          />
        </label>

        <label>
          Nudge cooldown (ms)
          <input
            type="number"
            min={5000}
            step={1000}
            value={draft.nudgeCooldownMs}
            onChange={(event) => update("nudgeCooldownMs", Number(event.target.value))}
          />
        </label>
      </div>

      <h4>Thresholds</h4>
      <div className="grid-two numeric-grid">
        <label>
          Face missing seconds
          <input
            type="number"
            min={1}
            max={20}
            value={draft.thresholds.faceMissingSeconds}
            onChange={(event) => updateThreshold("faceMissingSeconds", Number(event.target.value))}
          />
        </label>

        <label>
          Gaze away seconds
          <input
            type="number"
            min={1}
            max={20}
            value={draft.thresholds.gazeAwaySeconds}
            onChange={(event) => updateThreshold("gazeAwaySeconds", Number(event.target.value))}
          />
        </label>

        <label>
          Head down seconds
          <input
            type="number"
            min={1}
            max={20}
            value={draft.thresholds.headDownSeconds}
            onChange={(event) => updateThreshold("headDownSeconds", Number(event.target.value))}
          />
        </label>

        <label>
          STUCK stable screen seconds
          <input
            type="number"
            min={10}
            max={120}
            value={draft.thresholds.stuckStableScreenSeconds}
            onChange={(event) => updateThreshold("stuckStableScreenSeconds", Number(event.target.value))}
          />
        </label>

        <label>
          STUCK interaction idle seconds
          <input
            type="number"
            min={5}
            max={120}
            value={draft.thresholds.stuckMaxInteractionIdleSeconds}
            onChange={(event) => updateThreshold("stuckMaxInteractionIdleSeconds", Number(event.target.value))}
          />
        </label>

        <label>
          Yaw threshold
          <input
            type="number"
            min={5}
            max={45}
            value={draft.thresholds.gazeYawDegrees}
            onChange={(event) => updateThreshold("gazeYawDegrees", Number(event.target.value))}
          />
        </label>

        <label>
          Pitch threshold
          <input
            type="number"
            min={5}
            max={45}
            value={draft.thresholds.gazePitchDegrees}
            onChange={(event) => updateThreshold("gazePitchDegrees", Number(event.target.value))}
          />
        </label>

        <label>
          Screen change threshold
          <input
            type="number"
            min={0.02}
            max={1}
            step={0.01}
            value={draft.thresholds.screenChangeThreshold}
            onChange={(event) => updateThreshold("screenChangeThreshold", Number(event.target.value))}
          />
        </label>
      </div>

      <div className="settings-footer">
        <button
          type="button"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            await onSave(draft);
            setSaving(false);
          }}
        >
          {saving ? "Saving..." : "Save Settings"}
        </button>
      </div>
    </section>
  );
};
