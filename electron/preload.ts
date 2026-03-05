import { contextBridge, ipcRenderer } from "electron";
import { IPC_CHANNELS } from "@shared/constants";
import type { MainAction, StudyApi } from "@shared/types";

const api: StudyApi = {
  startSession: () => ipcRenderer.invoke(IPC_CHANNELS.START_SESSION),
  stopSession: () => ipcRenderer.invoke(IPC_CHANNELS.STOP_SESSION),
  getSessionStatus: () => ipcRenderer.invoke(IPC_CHANNELS.GET_STATUS),
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.GET_SETTINGS),
  saveSettings: (patch) => ipcRenderer.invoke(IPC_CHANNELS.SAVE_SETTINGS, patch),
  getDesktopSource: () => ipcRenderer.invoke(IPC_CHANNELS.GET_DESKTOP_SOURCE),
  sendMetricsEvent: (metrics) => {
    ipcRenderer.send(IPC_CHANNELS.METRICS_EVENT, metrics);
  },
  requestHelp: () => ipcRenderer.invoke(IPC_CHANNELS.REQUEST_HELP),
  acknowledgeFocus: () => ipcRenderer.invoke(IPC_CHANNELS.ACKNOWLEDGE_FOCUS),
  getReport: (sessionId?: number) => ipcRenderer.invoke(IPC_CHANNELS.GET_REPORT, sessionId),
  getHistory: (limit = 20) => ipcRenderer.invoke(IPC_CHANNELS.GET_HISTORY, limit),
  createFlashcard: (input) => ipcRenderer.invoke(IPC_CHANNELS.CREATE_FLASHCARD, input),
  generateAssist: (request) => ipcRenderer.invoke(IPC_CHANNELS.GENERATE_ASSIST, request),
  openExternal: (url) => ipcRenderer.invoke(IPC_CHANNELS.OPEN_EXTERNAL, url),
  resolveLocalImage: (filePath) => ipcRenderer.invoke(IPC_CHANNELS.RESOLVE_LOCAL_IMAGE, filePath),
  onAction: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, action: MainAction) => listener(action);
    ipcRenderer.on(IPC_CHANNELS.ACTION, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.ACTION, handler);
  },
  onOpenSettings: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IPC_CHANNELS.OPEN_SETTINGS, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.OPEN_SETTINGS, handler);
  },
  onOpenDashboard: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IPC_CHANNELS.OPEN_DASHBOARD, handler);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.OPEN_DASHBOARD, handler);
  }
};

contextBridge.exposeInMainWorld("studyApi", api);
