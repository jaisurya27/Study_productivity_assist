import fs from "node:fs";
import path from "node:path";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  shell,
  Tray
} from "electron";
import { APP_NAME, IPC_CHANNELS } from "@shared/constants";
import type { FlashcardInput, MainAction, MetricsEvent } from "@shared/types";
import { StudyDatabase } from "./db";
import { SessionController } from "./session-controller";
import { SettingsStore } from "./settings-store";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let sessionController: SessionController;

const devServerUrl = process.env.VITE_DEV_SERVER_URL;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const createMainWindow = async (): Promise<BrowserWindow> => {
  if (mainWindow) {
    return mainWindow;
  }

  mainWindow = new BrowserWindow({
    width: 1240,
    height: 880,
    minWidth: 980,
    minHeight: 700,
    show: false,
    title: APP_NAME,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  await loadRoute("dashboard");
  return mainWindow;
};

const loadRoute = async (route: "dashboard" | "settings" | "report"): Promise<void> => {
  const window = mainWindow ?? (await createMainWindow());

  if (devServerUrl) {
    const targetUrl = `${devServerUrl}/#/${route}`;
    let lastError: unknown;

    // Vite may be reachable on TCP but not yet serving HTTP during restarts.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        await window.loadURL(targetUrl);
        return;
      } catch (error) {
        lastError = error;
        await wait(350);
      }
    }

    throw lastError;
  } else {
    await window.loadFile(path.join(__dirname, "../dist-renderer/index.html"), {
      hash: `/${route}`
    });
  }
};

const showMainWindow = async (route: "dashboard" | "settings" | "report" = "dashboard") => {
  await loadRoute(route);
  mainWindow?.show();
  mainWindow?.focus();

  if (route === "settings") {
    mainWindow?.webContents.send(IPC_CHANNELS.OPEN_SETTINGS);
  } else {
    mainWindow?.webContents.send(IPC_CHANNELS.OPEN_DASHBOARD);
  }
};

const createTrayIcon = (): nativeImage => {
  const blackPixelPng =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8AABQMBgB6hYwoAAAAASUVORK5CYII=";
  return nativeImage.createFromDataURL(blackPixelPng).resize({ width: 16, height: 16 });
};

const updateTrayMenu = () => {
  if (!tray) {
    return;
  }

  const status = sessionController.getStatus();

  const menu = Menu.buildFromTemplate([
    {
      label: "Start Session",
      click: () => {
        const next = sessionController.startSession();
        updateTrayMenu();
        broadcastAction({
          type: "update_state",
          state: next.state,
          payload: {
            running: next.running,
            sessionId: next.sessionId,
            startedAt: next.startedAt
          }
        });
      },
      enabled: !status.running
    },
    {
      label: "Stop Session",
      click: () => {
        const result = sessionController.stopSession();
        updateTrayMenu();
        broadcastAction({
          type: "update_state",
          state: result.status.state,
          payload: {
            running: result.status.running,
            sessionId: result.status.sessionId,
            report: result.report
          }
        });

        void showMainWindow("report");
      },
      enabled: status.running
    },
    {
      type: "separator"
    },
    {
      label: "Open Dashboard",
      click: () => {
        void showMainWindow("dashboard");
      }
    },
    {
      label: "Settings",
      click: () => {
        void showMainWindow("settings");
      }
    },
    {
      label: "Need Help Now",
      click: () => {
        const action = sessionController.requestManualAssist();
        broadcastAction(action);
        void showMainWindow("dashboard");
      },
      enabled: status.running
    },
    {
      type: "separator"
    },
    {
      label: "Quit",
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(menu);
};

const createTray = () => {
  tray = new Tray(createTrayIcon());
  tray.setToolTip(APP_NAME);
  tray.on("double-click", () => {
    void showMainWindow("dashboard");
  });
  updateTrayMenu();
};

const maybeShowNotification = (action: MainAction) => {
  if (action.type === "show_nudge") {
    shell.beep();
    if (Notification.isSupported()) {
      const message = (action.payload?.message as string) ?? "Focus";
      new Notification({
        title: message,
        body: "Head position suggests attention drift. Return to screen."
      }).show();
    }
  }

  if (action.type === "show_assist_popup" && Notification.isSupported()) {
    new Notification({
      title: "Study Assist",
      body: "You might be stuck. Open assist options when ready."
    }).show();
  }
};

const broadcastAction = (action: MainAction) => {
  mainWindow?.webContents.send(IPC_CHANNELS.ACTION, action);
  maybeShowNotification(action);
};

const registerIpc = () => {
  ipcMain.handle(IPC_CHANNELS.START_SESSION, () => {
    const status = sessionController.startSession();
    updateTrayMenu();
    broadcastAction({
      type: "update_state",
      state: status.state,
      payload: {
        running: status.running,
        sessionId: status.sessionId,
        startedAt: status.startedAt
      }
    });
    return status;
  });

  ipcMain.handle(IPC_CHANNELS.STOP_SESSION, () => {
    const result = sessionController.stopSession();
    updateTrayMenu();
    broadcastAction({
      type: "update_state",
      state: result.status.state,
      payload: {
        running: result.status.running,
        sessionId: result.status.sessionId,
        report: result.report
      }
    });
    return result;
  });

  ipcMain.handle(IPC_CHANNELS.GET_STATUS, () => {
    return sessionController.getStatus();
  });

  ipcMain.handle(IPC_CHANNELS.GET_SETTINGS, () => {
    return sessionController.getSettings();
  });

  ipcMain.handle(IPC_CHANNELS.SAVE_SETTINGS, (_event, patch) => {
    return sessionController.saveSettings(patch);
  });

  ipcMain.handle(IPC_CHANNELS.GET_HISTORY, (_event, limit?: number) => {
    return sessionController.getHistory(limit);
  });

  ipcMain.handle(IPC_CHANNELS.GET_REPORT, (_event, sessionId?: number) => {
    return sessionController.getReport(sessionId);
  });

  ipcMain.handle(IPC_CHANNELS.CREATE_FLASHCARD, (_event, input: FlashcardInput) => {
    return sessionController.createFlashcard(input);
  });

  ipcMain.handle(IPC_CHANNELS.GENERATE_ASSIST, (_event, request) => {
    return sessionController.generateAssist(request);
  });

  ipcMain.handle(IPC_CHANNELS.REQUEST_HELP, () => {
    const action = sessionController.requestManualAssist();
    broadcastAction(action);
    return action;
  });

  ipcMain.handle(IPC_CHANNELS.ACKNOWLEDGE_FOCUS, () => {
    const action = sessionController.acknowledgeFocus();
    broadcastAction(action);
    return action;
  });

  ipcMain.handle(IPC_CHANNELS.GET_DESKTOP_SOURCE, async () => {
    return null;
  });

  ipcMain.handle(IPC_CHANNELS.OPEN_EXTERNAL, async (_event, url: string) => {
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.RESOLVE_LOCAL_IMAGE, async (_event, filePath: string) => {
    if (typeof filePath !== "string" || filePath.trim().length === 0) {
      return null;
    }

    try {
      const resolvedPath = path.resolve(filePath);
      const ext = path.extname(resolvedPath).toLowerCase();
      const mime =
        ext === ".png"
          ? "image/png"
          : ext === ".webp"
            ? "image/webp"
            : ext === ".gif"
              ? "image/gif"
              : "image/jpeg";

      const payload = await fs.promises.readFile(resolvedPath);
      return `data:${mime};base64,${payload.toString("base64")}`;
    } catch (error) {
      console.warn(`[media] failed to read local image: ${filePath}`, error);
      return null;
    }
  });

  ipcMain.on(IPC_CHANNELS.METRICS_EVENT, (_event, metrics: MetricsEvent) => {
    const result = sessionController.processMetrics(metrics);
    for (const action of result.actions) {
      broadcastAction(action);
    }
  });
};

const bootstrap = async () => {
  await app.whenReady();

  const userDataPath = app.getPath("userData");
  const db = new StudyDatabase(path.join(userDataPath, "study-tool.sqlite"));
  const settingsStore = new SettingsStore(userDataPath);
  sessionController = new SessionController(db, settingsStore, userDataPath);

  registerIpc();
  await createMainWindow();
  createTray();

  // Open the dashboard on startup in both dev and production.
  await showMainWindow("dashboard");

  app.on("activate", () => {
    void showMainWindow("dashboard");
  });
};

app.on("before-quit", () => {
  isQuitting = true;
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    // Keep running in tray on non-macOS too.
  }
});

void bootstrap().catch((error) => {
  console.error("Failed to bootstrap Electron app", error);
});
