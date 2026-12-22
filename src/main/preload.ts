import { contextBridge, ipcRenderer } from 'electron';
import type {
  AutoRepairApi,
  DetectRequest,
  ExportResult,
  ReviewStatus,
  RtspFrame,
  RtspStartResult,
  RtspStatus,
} from '../shared/types';

const api: AutoRepairApi = {
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (config) => ipcRenderer.invoke('config:save', config),
  detect: (request: DetectRequest) => ipcRenderer.invoke('vision:detect', request),
  listEvents: () => ipcRenderer.invoke('events:list'),
  updateEventReview: (id: string, status: ReviewStatus, note?: string) =>
    ipcRenderer.invoke('events:update', id, status, note),
  clearEvents: () => ipcRenderer.invoke('events:clear'),
  saveCsv: (csv: string, defaultName: string): Promise<ExportResult> =>
    ipcRenderer.invoke('csv:save', csv, defaultName),
  openDataDir: () => ipcRenderer.invoke('app:open-data-dir'),
  resetVisionSession: () => ipcRenderer.invoke('vision:reset'),
  startRtsp: (url: string): Promise<RtspStartResult> => ipcRenderer.invoke('rtsp:start', url),
  stopRtsp: () => ipcRenderer.invoke('rtsp:stop'),
  onRtspFrame: (callback: (frame: RtspFrame) => void) => {
    ipcRenderer.removeAllListeners('rtsp:frame');
    ipcRenderer.on('rtsp:frame', (_event, frame: RtspFrame) => callback(frame));
  },
  onRtspStatus: (callback: (status: RtspStatus) => void) => {
    ipcRenderer.removeAllListeners('rtsp:status');
    ipcRenderer.on('rtsp:status', (_event, status: RtspStatus) => callback(status));
  },
};

contextBridge.exposeInMainWorld('autoRepairAPI', api);
