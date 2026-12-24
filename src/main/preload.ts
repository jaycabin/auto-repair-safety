import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppConfig,
  AuditRecord,
  AutoRepairApi,
  BackupExportResult,
  BackupImportResult,
  ClearSamplesResult,
  DetectRequest,
  EventReviewBatchResult,
  EventReviewChange,
  ExportResult,
  JsonOpenResult,
  NotificationTestResult,
  RetentionRunResult,
  ReviewStatus,
  RtspFrame,
  RtspStartResult,
  RtspStatus,
  SampleSummary,
  SecurityResult,
  SecurityState,
  StorageInfo,
  WebhookChannel,
  AddSampleResult,
} from '../shared/types';

const api: AutoRepairApi = {
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (config: AppConfig) => ipcRenderer.invoke('config:save', config),
  detect: (request: DetectRequest) => ipcRenderer.invoke('vision:detect', request),
  listEvents: () => ipcRenderer.invoke('events:list'),
  updateEventReview: (id: string, status: ReviewStatus, note?: string) =>
    ipcRenderer.invoke('events:update', id, status, note),
  updateEventReviews: (changes: EventReviewChange[]): Promise<EventReviewBatchResult> =>
    ipcRenderer.invoke('events:update-batch', changes),
  getEventClip: (id: string) => ipcRenderer.invoke('events:clip', id),
  clearEvents: () => ipcRenderer.invoke('events:clear'),
  saveCsv: (csv: string, defaultName: string): Promise<ExportResult> =>
    ipcRenderer.invoke('csv:save', csv, defaultName),
  saveJson: (json: string, defaultName: string): Promise<ExportResult> =>
    ipcRenderer.invoke('json:save', json, defaultName),
  exportAnnotatedVideo: (
    buffer: ArrayBuffer | Uint8Array,
    defaultName: string,
  ): Promise<ExportResult> =>
    ipcRenderer.invoke('video:export-annotated', buffer, defaultName),
  openJson: (): Promise<JsonOpenResult> => ipcRenderer.invoke('json:open'),
  openDataDir: () => ipcRenderer.invoke('app:open-data-dir'),
  getStorageInfo: (): Promise<StorageInfo> => ipcRenderer.invoke('storage:info'),
  runRetention: (): Promise<RetentionRunResult> => ipcRenderer.invoke('storage:retention-run'),
  exportBackup: (): Promise<BackupExportResult> => ipcRenderer.invoke('storage:backup-export'),
  importBackup: (): Promise<BackupImportResult> => ipcRenderer.invoke('storage:backup-import'),
  getSampleSummary: (): Promise<SampleSummary> => ipcRenderer.invoke('samples:summary'),
  addMisreportSample: (eventId: string, note?: string): Promise<AddSampleResult> =>
    ipcRenderer.invoke('samples:add', eventId, note),
  exportMisreportSamples: (): Promise<ExportResult> => ipcRenderer.invoke('samples:export'),
  clearMisreportSamples: (): Promise<ClearSamplesResult> => ipcRenderer.invoke('samples:clear'),
  getSecurityState: (): Promise<SecurityState> => ipcRenderer.invoke('security:state'),
  setSecurityPin: (pin: string, currentPin?: string, actor?: string): Promise<SecurityResult> =>
    ipcRenderer.invoke('security:set-pin', pin, currentPin, actor),
  clearSecurityPin: (pin: string): Promise<SecurityResult> =>
    ipcRenderer.invoke('security:clear-pin', pin),
  unlockSecurity: (pin: string, actor?: string): Promise<SecurityResult> =>
    ipcRenderer.invoke('security:unlock', pin, actor),
  lockSecurity: (): Promise<SecurityState> => ipcRenderer.invoke('security:lock'),
  getAudit: (limit?: number): Promise<AuditRecord[]> => ipcRenderer.invoke('audit:list', limit),
  testNotification: (channel: WebhookChannel): Promise<NotificationTestResult> =>
    ipcRenderer.invoke('notifications:test', channel),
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
  onEventsChanged: (callback: () => void) => {
    ipcRenderer.removeAllListeners('events:changed');
    ipcRenderer.on('events:changed', () => callback());
  },
  onMuteShortcut: (callback: () => void) => {
    ipcRenderer.removeAllListeners('app:mute-toggle');
    ipcRenderer.on('app:mute-toggle', () => callback());
  },
};

contextBridge.exposeInMainWorld('autoRepairAPI', api);
