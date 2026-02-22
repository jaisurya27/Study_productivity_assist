# Productive Assisted Study Tool

Cross-platform Electron + React + TypeScript desktop app that runs locally (no remote backend) and orchestrates:
- Screen context sampling (every 2s)
- Webcam attention proxy (MediaPipe Tasks Vision with fallback)
- Microphone voice activity detection (local RMS VAD)
- Focus state machine (`FOCUSED`, `DISTRACTED`, `STUCK`)
- Nudges, assist popup, session reports, and flashcards
- SQLite storage via `better-sqlite3`

## Stack
- Electron (main process orchestration, tray, notifications, SQLite logging)
- Vite + React (renderer UI + capture/inference pipelines)
- Shared TypeScript contracts in `shared/`

## Project Layout
- `electron/` main process, preload bridge, DB and state machine logic
- `renderer/` React UI, capture services, dashboard/settings/report
- `shared/` IPC channels, settings defaults, shared event types

## Dev Setup
1. Install dependencies:
```bash
npm install
```
2. Run development mode:
```bash
npm run dev
```

This starts:
- Vite dev server (`renderer`)
- esbuild watch (`electron` main/preload)
- Electron app process (auto-restarts on main bundle changes)

## Build / Package
Build production bundles:
```bash
npm run build
```

Create desktop installers:
```bash
npm run dist
```

`electron-builder` is configured in `package.json` for macOS/Windows/Linux targets.

## OS Permissions
The app needs the following user permissions:
- Screen recording
- Camera
- Microphone
- Notifications (for nudge toasts)

### macOS
Grant permissions under:
- `System Settings -> Privacy & Security -> Screen Recording`
- `System Settings -> Privacy & Security -> Camera`
- `System Settings -> Privacy & Security -> Microphone`

Restart the app after granting permissions.

## Privacy
- No remote backend.
- Raw webcam video is never stored.
- Raw audio is not stored by default.
- Screenshots are only stored on trigger events and only when enabled.
- Short audio clips are only captured around `STUCK` events when enabled.

## Current Milestone Coverage
- Tray with `Start Session`, `Stop Session`, `Open Dashboard`, `Settings`, `Quit`
- Session lifecycle + SQLite schema/logging
- Renderer capture pipelines and 2s aggregated `metrics_event`
- Main-process state classifier + action dispatch
- Assist popup with offline template generation
- Session report view with segments + top stuck contexts + flashcards
- Settings view with thresholds/toggles
- Demo mode simulation

## Known Limitations
- OCR now runs on gaze-crop screenshots in the renderer and stores extracted text in `events.context_text`.
- OCR uses Tesseract.js loaded from CDN at runtime; if unavailable (offline/network blocked), extraction falls back to heuristic/no-text.
- MediaPipe model/wasm currently fetched from public CDN (fallback used if unavailable).
- VAD is lightweight RMS-based in this MVP (not Silero yet).
- Active window title for arbitrary desktop apps is limited by OS APIs and not guaranteed.
- System audio capture is not included.
