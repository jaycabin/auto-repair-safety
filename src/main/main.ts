import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray,
} from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { userInfo } from 'node:os';
import { performance } from 'node:perf_hooks';
import type {
  AddSampleResult,
  AppConfig,
  AppInfo,
  AuditRecord,
  BackupExportResult,
  BackupImportResult,
  ClearSamplesResult,
  DetectRequest,
  DetectResult,
  EventRecord,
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
  SecurityResult,
  SecurityState,
  StorageInfo,
  WebhookChannel,
} from '../shared/types';
import { APP_NAME, APP_VERSION, normalizeConfig } from '../shared/defaults';
import { AppStore } from './store';
import { SafetyAnalyzer } from './analyzer';
import { VisionClient } from './visionClient';
import { RtspStream } from './rtsp';
import { FrameHealthMonitor } from './frameHealth';
import { AuditLog } from './audit';
import { SecurityService, type SessionId } from './security';
import { StorageService } from './storage';
import { ClipRecorder } from './clipRecorder';
import { NotificationService } from './notifications';
import type { NotificationDispatchResult } from './notifications';
import { applyLinuxAutostart } from './linuxAutostart';

function linuxSessionType(): string | null {
  if (process.platform !== 'linux') return null;
  const type = process.env.XDG_SESSION_TYPE?.trim().toLowerCase();
  if (type) return type;
  if (process.env.WAYLAND_DISPLAY) return 'wayland';
  if (process.env.DISPLAY) return 'x11';
  return null;
}

app.setName('AutoRepairGuard');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Wayland 下全局快捷键没有 X11 抓键能力；Electron 可通过 xdg-desktop-portal 的
// GlobalShortcuts 接口注册（需桌面门户支持，失败时仍按不可用降级）。
if (process.platform === 'linux' && linuxSessionType() === 'wayland') {
  app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal');
}

let mainWindow: BrowserWindow | null = null;
let store: AppStore;
let analyzer: SafetyAnalyzer;
let visionClient: VisionClient;
let rtspStream: RtspStream;
let frameHealth: FrameHealthMonitor;
let auditLog: AuditLog;
let securityService: SecurityService;
let storageService: StorageService;
let clipRecorder: ClipRecorder | null = null;
let notificationService: NotificationService;
let tray: Tray | null = null;
let isQuitting = false;
let autoRetentionTimer: ReturnType<typeof setInterval> | null = null;
let muteShortcutRegistered = false;
let fullscreenApplied = false;
let modelsDir: string;
let detectQueue: Promise<unknown> = Promise.resolve();
let visionEpoch = 0;
let lastAnalysisNow = 0;

function resolveDataDir(): string {
  if (process.env.AR_DATA_DIR) return resolve(process.env.AR_DATA_DIR);
  return app.getPath('userData');
}

function resolveModelsDir(): string {
  if (process.env.AR_MODELS_DIR) return resolve(process.env.AR_MODELS_DIR);
  if (app.isPackaged) return join(process.resourcesPath, 'models');
  return join(app.getAppPath(), 'models');
}

/**
 * 托盘与窗口图标。Linux 打包后是 resources/icon.png；Windows 额外资源也带上，
 * 开发时回退到 build/icon.png（256px）。缺图标时返回 null，由调用方降级。
 */
function resolveAppIconFile(preferTray = false): string | null {
  const packagedCandidates = preferTray
    ? ['tray-icon.png', 'icon.png']
    : ['icon.png', 'tray-icon.png'];
  if (app.isPackaged) {
    for (const name of packagedCandidates) {
      const file = join(process.resourcesPath, name);
      if (existsSync(file)) return file;
    }
  }
  const devFile = join(app.getAppPath(), 'build', 'icon.png');
  return existsSync(devFile) ? devFile : null;
}

function modelInfos(): AppInfo['models'] {
  return [
    {
      name: '人员 / 手机检测',
      file: 'coco-yolo11n.onnx',
      description: 'YOLO11n（COCO 80 类预训练），本系统使用 person 与 cell phone 两类。',
      source: 'Ultralytics YOLO11n 官方权重',
      license: 'AGPL-3.0（Ultralytics）；商业交付前需确认商业授权或替换',
    },
    {
      name: '姿态 / 跌倒',
      file: 'pose-yolo11n.onnx',
      description: 'YOLO11n-pose，输出 17 个 COCO 人体关键点，用于姿态与疑似跌倒判断。',
      source: 'Ultralytics YOLO11n-pose 官方权重',
      license: 'AGPL-3.0（Ultralytics）；商业交付前需确认商业授权或替换',
    },
    {
      name: '安全帽 / 反光背心',
      file: 'ppe-yolo11n.onnx',
      description: '5 类：hat、nohat、vest、novest、person；用于头部/躯干 PPE 状态判断。',
      source: 'wesjos/Yolo-hard-hat-safety-vest（Hugging Face）',
      license: '模型卡 Apache-2.0；基座 YOLO11 涉及 AGPL-3.0，需自行复核',
    },
  ];
}

function enqueueDetect<T>(task: () => Promise<T>): Promise<T> {
  const result = detectQueue.then(task, task);
  detectQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function resetAnalysisSession(): void {
  visionEpoch += 1;
  analyzer?.reset();
  frameHealth?.reset();
  clipRecorder?.reset();
}

/* ---------------- 权限 / 审计 / 对话框辅助 ---------------- */

function defaultActor(): string {
  try {
    return userInfo().username || '操作员';
  } catch {
    return '操作员';
  }
}

function sessionOf(event: IpcMainInvokeEvent): SessionId {
  return event.sender.id;
}

function actorOfEvent(event: IpcMainInvokeEvent): string {
  return securityService?.actorOf(sessionOf(event)) || defaultActor();
}

function requireUnlockedFor(event: IpcMainInvokeEvent): void {
  const result = securityService.requireUnlocked(sessionOf(event));
  if (!result.ok) throw new Error(result.error || '管理已锁定，请先解锁');
}

function parentWindow(event?: IpcMainInvokeEvent): BrowserWindow | null {
  if (event) {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (senderWindow && !senderWindow.isDestroyed()) return senderWindow;
  }
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

function timestampSlug(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function cleanFileName(name: unknown, fallback: string): string {
  const raw = typeof name === 'string' && name.trim() ? name.trim() : fallback;
  const safe = raw.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
  return safe || fallback;
}

async function pickSaveJson(event: IpcMainInvokeEvent, title: string, defaultName: string): Promise<string | null> {
  const parent = parentWindow(event);
  const options = {
    title,
    defaultPath: cleanFileName(defaultName, 'autorepairguard.json'),
    filters: [{ name: 'JSON 文件', extensions: ['json'] }],
  };
  const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) return null;
  return result.filePath;
}

async function pickOpenJson(event: IpcMainInvokeEvent, title: string): Promise<string | null> {
  const parent = parentWindow(event);
  const options = {
    title,
    properties: ['openFile' as const],
    filters: [{ name: 'JSON 文件', extensions: ['json'] }],
  };
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
}

function broadcastEventsChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      try {
        win.webContents.send('events:changed');
      } catch {
        /* 窗口正在销毁 */
      }
    }
  }
}

const REVIEW_STATUS_TEXT: Record<ReviewStatus, string> = {
  open: '待处理',
  confirmed: '已确认',
  false_positive: '误报',
};

function changedConfigSections(previous: AppConfig, next: AppConfig): string[] {
  const sections: string[] = [];
  if (JSON.stringify(previous.general) !== JSON.stringify(next.general)) sections.push('通用设置');
  if (JSON.stringify(previous.cameras) !== JSON.stringify(next.cameras)) sections.push('规则与区域');
  if (previous.activeCameraId !== next.activeCameraId) sections.push('当前工位');
  if (JSON.stringify(previous.activeSource ?? null) !== JSON.stringify(next.activeSource ?? null)) {
    sections.push('视频源');
  }
  if (JSON.stringify(previous.duty) !== JSON.stringify(next.duty)) sections.push('值班设置');
  if (JSON.stringify(previous.retention) !== JSON.stringify(next.retention)) sections.push('留存设置');
  if (JSON.stringify(previous.notifications) !== JSON.stringify(next.notifications)) sections.push('通知设置');
  return sections;
}

/* ---------------- 留存自动清理 ---------------- */

function runAutoRetention(): RetentionRunResult | null {
  if (!storageService) return null;
  try {
    const result = storageService.runAutoRetention();
    const touched = result.removedEvents + result.removedSnapshots + result.removedClips;
    if (touched > 0) {
      auditLog?.append(defaultActor(), 'retention_run', `自动清理 ${result.removedEvents} 条事件，释放 ${result.freedBytes} 字节`);
      broadcastEventsChanged();
    }
    return result;
  } catch (error) {
    console.error('[main] 自动留存清理失败:', error);
    return null;
  }
}

/* ---------------- 出站通知（#13） ---------------- */

async function dispatchNotifications(events: EventRecord[]): Promise<void> {
  if (!notificationService || events.length === 0) return;
  try {
    const settings = store.loadConfig().notifications;
    if (!settings.enabled) return;
    for (const event of events) {
      const result: NotificationDispatchResult = await notificationService.notifyEvent(event, settings);
      if (!result.attempted || result.results.length === 0) continue;
      const sentNames = result.results.filter((item) => item.ok).map((item) => item.channelName);
      const failedNames = result.results.filter((item) => !item.ok).map((item) => item.channelName);
      if (sentNames.length > 0) {
        auditLog.append(
          defaultActor(),
          'notification_sent',
          `${event.title} · 已送达：${sentNames.join('、')}`,
        );
      }
      if (failedNames.length > 0) {
        auditLog.append(
          defaultActor(),
          'notification_failed',
          `${event.title} · 失败：${failedNames.join('、')}`,
        );
      }
    }
  } catch (error) {
    console.error('[main] 发送通知失败:', error);
  }
}

function sameSource(a: AppConfig['activeSource'], b: AppConfig['activeSource']): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function decodeDataUrl(dataUrl: string): Buffer {
  if (typeof dataUrl !== 'string' || !dataUrl) throw new Error('缺少画面数据');
  let base64 = dataUrl;
  if (dataUrl.startsWith('data:')) {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) throw new Error('画面数据格式错误');
    base64 = dataUrl.slice(comma + 1);
  }
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0) throw new Error('画面数据为空');
  if (buffer.length > 12 * 1024 * 1024) throw new Error('画面数据过大');
  return buffer;
}

function errorDetectResult(req: Partial<DetectRequest>, error: unknown): DetectResult {
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    frameId: typeof req?.frameId === 'string' ? req.frameId : '',
    timestamp: typeof req?.timestamp === 'number' ? req.timestamp : Date.now(),
    width: 0,
    height: 0,
    persons: [],
    events: [],
    timings: { inferenceMs: 0, totalMs: 0 },
  };
}

/* ---------------- 值班窗口 / 托盘 / 快捷键 ---------------- */

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (app.isReady()) createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function setupTray(enabled: boolean): void {
  if (!enabled) {
    if (tray) {
      try {
        tray.destroy();
      } catch {
        /* 忽略托盘销毁失败 */
      }
      tray = null;
    }
    return;
  }
  if (tray) return;
  try {
    const iconPath = resolveAppIconFile(true);
    if (!iconPath) return;
    const image = nativeImage.createFromPath(iconPath);
    if (image.isEmpty()) return;
    // Linux 的 AppIndicator/StatusNotifier 使用约 22px 的小图标；Windows 托盘用 16px。
    const traySize = process.platform === 'linux' ? 22 : 16;
    tray = new Tray(image.resize({ width: traySize, height: traySize }));
    tray.setToolTip(APP_NAME);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗口', click: () => showMainWindow() },
        { type: 'separator' },
        {
          label: '退出',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ]),
    );
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  } catch (error) {
    console.error('[main] 创建托盘失败:', error);
    tray = null;
  }
}

function applyMuteShortcut(enabled: boolean): void {
  const accelerator = 'CommandOrControl+Shift+M';
  try {
    if (enabled) {
      if (muteShortcutRegistered) return;
      muteShortcutRegistered = globalShortcut.register(accelerator, () => {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            try {
              win.webContents.send('app:mute-toggle');
            } catch {
              /* 窗口正在销毁 */
            }
          }
        }
      });
      if (!muteShortcutRegistered) console.warn('[main] 全局静音快捷键注册失败，可能被其他程序占用');
    } else if (muteShortcutRegistered) {
      globalShortcut.unregister(accelerator);
      muteShortcutRegistered = false;
    }
  } catch (error) {
    console.error('[main] 应用全局快捷键失败:', error);
  }
}

function applyDutySettings(config: AppConfig): void {
  try {
    if (app.isPackaged) {
      if (process.platform === 'linux') {
        // Linux：XDG autostart。AppImage 下必须写 AppImage 自身的路径，而不是
        // 每次挂载在 /tmp/.mount_* 下的临时可执行文件；若用户以 --no-sandbox
        // 启动 AppImage，自启也带上同一参数以便开机后能正常起来。
        const appImage = process.env.APPIMAGE?.trim();
        const args =
          appImage && process.argv.includes('--no-sandbox') ? ['--no-sandbox'] : [];
        const result = applyLinuxAutostart(config.duty.autoLaunch === true, {
          execPath: appImage || process.execPath,
          args,
        });
        if (!result.ok) {
          console.warn('[main] 设置 Linux 开机自启失败:', result.error);
        } else if (config.duty.autoLaunch && result.changed) {
          console.log('[main] 已写入 Linux 开机自启:', result.path);
        }
      } else {
        app.setLoginItemSettings({
          openAtLogin: config.duty.autoLaunch === true,
          path: process.execPath,
          args: [],
        });
      }
    }
  } catch (error) {
    console.error('[main] 设置开机自启失败:', error);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setAlwaysOnTop(config.duty.alwaysOnTop === true);
    if (config.duty.startFullscreen) {
      if (!fullscreenApplied) {
        fullscreenApplied = true;
        mainWindow.setFullScreen(true);
      }
    } else {
      fullscreenApplied = false;
    }
  }
  setupTray(config.duty.minimizeToTray === true);
  applyMuteShortcut(config.duty.muteShortcut !== false);
}

function setupIpc(): void {
  ipcMain.handle('app:info', async (): Promise<AppInfo> => {
    return {
      appName: APP_NAME,
      version: APP_VERSION,
      isPackaged: app.isPackaged,
      platform: process.platform,
      dataDir: store.dataDir,
      eventsDir: store.snapshotsDir,
      modelsDir,
      models: modelInfos(),
      disclaimer:
        '当前为公开模型演示基线，未使用汽修现场数据训练或验证；检测结果仅供参考，不应用于处罚或事故责任认定。遮挡、逆光、远距离或人员过小会显示“无法判定”。',
      capabilities: {
        autostart: !app.isPackaged
          ? 'unsupported'
          : process.platform === 'linux'
            ? 'xdg-autostart'
            : process.platform === 'win32' || process.platform === 'darwin'
              ? 'login-item'
              : 'unsupported',
        trayActive: Boolean(tray),
        muteShortcut: muteShortcutRegistered,
        sessionType: linuxSessionType(),
      },
    };
  });

  ipcMain.handle('config:get', async (): Promise<AppConfig> => store.loadConfig());

  ipcMain.handle('config:save', async (event, input: AppConfig): Promise<AppConfig> => {
    requireUnlockedFor(event);
    const previous = store.loadConfig();
    const saved = store.saveConfig(input);
    if (previous.activeCameraId !== saved.activeCameraId || !sameSource(previous.activeSource, saved.activeSource)) {
      resetAnalysisSession();
    }
    const sections = changedConfigSections(previous, saved);
    auditLog.append(
      actorOfEvent(event),
      'config_saved',
      sections.length ? sections.join('、') : '保存配置',
    );
    applyDutySettings(saved);
    if (saved.retention.enabled) runAutoRetention();
    return saved;
  });

  ipcMain.handle('vision:detect', async (event, request: DetectRequest): Promise<DetectResult> => {
    const start = performance.now();
    return await enqueueDetect(async () => {
      try {
        const epoch = visionEpoch;
        if (!request || typeof request !== 'object' || typeof request.jpegDataUrl !== 'string') {
          return errorDetectResult({}, '检测请求格式错误');
        }
        const jpeg = decodeDataUrl(request.jpegDataUrl);
        const config = store.loadConfig();
        const camera =
          config.cameras.find((c) => c.id === request.cameraId) ??
          config.cameras.find((c) => c.id === config.activeCameraId) ??
          config.cameras[0];
        if (!camera) return errorDetectResult(request, '未配置摄像头');
        const raw = await visionClient.detect(jpeg, config.general.modelProfile);
        if (epoch !== visionEpoch) {
          // 画面源/会话已切换，丢弃旧会话的在途结果，避免旧帧重建轨迹或写入事件。
          return {
            ok: true,
            frameId: request.frameId,
            timestamp: request.timestamp,
            width: raw.width,
            height: raw.height,
            persons: [],
            events: [],
            timings: { inferenceMs: raw.timings.totalMs, totalMs: performance.now() - start },
          } satisfies DetectResult;
        }
        // 规则计时使用主进程单调递增的接收时间，不信任渲染进程时钟（NTP/手动调整可能回拨）。
        const now = Math.max(Date.now(), lastAnalysisNow + 1);
        lastAnalysisNow = now;
        clipRecorder?.pushFrame(camera.id, jpeg, now);
        const health = frameHealth.check({
          cameraId: camera.id,
          jpeg,
          source: request.source,
          now,
        });
        const analysis = analyzer.analyze({
          raw,
          now,
          config: {
            cameraId: camera.id,
            cameraName: camera.name,
            zones: camera.zones,
            rules: camera.rules,
            sensitivity: config.general.sensitivity,
            modelProfile: config.general.modelProfile,
          },
        });
        const savedEvents: EventRecord[] = [];
        const persistedEvents: EventRecord[] = [];
        for (const event of analysis.events) {
          try {
            const saved = store.addEvent(event, jpeg);
            savedEvents.push(saved);
            persistedEvents.push(saved);
          } catch (error) {
            console.error('[main] 保存事件失败:', error);
            savedEvents.push(event);
          }
        }
        if (persistedEvents.length > 0) {
          try {
            clipRecorder?.onEvents(camera.id, persistedEvents);
          } catch (error) {
            console.error('[main] 登记短视频片段失败:', error);
          }
          void dispatchNotifications(persistedEvents);
        }
        const result: DetectResult = {
          ok: true,
          frameId: request.frameId,
          timestamp: request.timestamp,
          width: raw.width,
          height: raw.height,
          persons: analysis.persons,
          events: savedEvents,
          timings: {
            inferenceMs: raw.timings.totalMs,
            totalMs: performance.now() - start,
          },
          frameHealth: health,
        };
        return result;
      } catch (error) {
        console.error('[main] 检测失败:', error);
        return errorDetectResult(request, error);
      }
    });
  });

  ipcMain.handle('events:list', async (): Promise<EventRecord[]> => store.listEvents());

  ipcMain.handle(
    'events:update',
    async (event, id: string, status: ReviewStatus, note?: string): Promise<EventRecord | null> => {
      requireUnlockedFor(event);
      if (typeof id !== 'string' || !['open', 'confirmed', 'false_positive'].includes(status)) return null;
      const actor = actorOfEvent(event);
      const updated = store.updateReview(id, status, typeof note === 'string' ? note : undefined, actor);
      if (updated) auditLog.append(actor, 'event_reviewed', `${updated.title} → ${REVIEW_STATUS_TEXT[status]}`);
      return updated;
    },
  );

  ipcMain.handle(
    'events:update-batch',
    async (event, changes: EventReviewChange[]): Promise<EventReviewBatchResult> => {
      requireUnlockedFor(event);
      const valid = (Array.isArray(changes) ? changes : []).filter(
        (change): change is EventReviewChange =>
          !!change &&
          typeof change.id === 'string' &&
          ['open', 'confirmed', 'false_positive'].includes(change.status),
      );
      const actor = actorOfEvent(event);
      const result = store.updateReviews(valid, actor);
      if (result.updated.length > 0) {
        const statuses = Array.from(
          new Set(result.updated.map((item) => REVIEW_STATUS_TEXT[item.reviewStatus] ?? item.reviewStatus)),
        );
        auditLog.append(actor, 'events_reviewed_batch', `${result.updated.length} 条 → ${statuses.join('/')}`);
      }
      return result;
    },
  );

  ipcMain.handle('events:clip', async (_event, id: string): Promise<string | null> => {
    if (typeof id !== 'string') return null;
    const data = store.getEventClip(id);
    return typeof data === 'string' && data ? data : null;
  });

  ipcMain.handle('events:clear', async (event): Promise<void> => {
    requireUnlockedFor(event);
    store.clearEvents();
    clipRecorder?.reset();
    auditLog.append(actorOfEvent(event), 'events_cleared', '清空事件');
    broadcastEventsChanged();
  });

  ipcMain.handle('csv:save', async (event, csv: string, defaultName: string): Promise<ExportResult> => {
    try {
      if (typeof csv !== 'string') return { saved: false, error: '导出内容无效' };
      const parent = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
      const safeName = (typeof defaultName === 'string' ? defaultName : 'events.csv').replace(/[\\/:*?"<>|]/g, '_');
      const result = parent
        ? await dialog.showSaveDialog(parent, {
            title: '导出事件记录',
            defaultPath: safeName.endsWith('.csv') ? safeName : `${safeName}.csv`,
            filters: [{ name: 'CSV 文件', extensions: ['csv'] }],
          })
        : await dialog.showSaveDialog({
            title: '导出事件记录',
            defaultPath: safeName.endsWith('.csv') ? safeName : `${safeName}.csv`,
            filters: [{ name: 'CSV 文件', extensions: ['csv'] }],
          });
      if (result.canceled || !result.filePath) return { saved: false };
      store.writeCsv(result.filePath, csv);
      return { saved: true, path: result.filePath };
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('json:save', async (event, json: unknown, defaultName: unknown): Promise<ExportResult> => {
    try {
      if (typeof json !== 'string') return { saved: false, error: '导出内容无效' };
      const fallback = 'autorepairguard.json';
      const safe = cleanFileName(defaultName, fallback);
      const filePath = await pickSaveJson(event, '导出 JSON', safe.endsWith('.json') ? safe : `${safe}.json`);
      if (!filePath) return { saved: false, canceled: true };
      writeFileSync(filePath, json, 'utf8');
      return { saved: true, path: filePath };
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('json:open', async (event): Promise<JsonOpenResult> => {
    try {
      const filePath = await pickOpenJson(event, '选择 JSON 文件');
      if (!filePath) return { opened: false, canceled: true };
      const data = readFileSync(filePath, 'utf8');
      return { opened: true, data, path: filePath };
    } catch (error) {
      return { opened: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  /* ---------------- 留存与备份 ---------------- */

  ipcMain.handle('storage:info', async (): Promise<StorageInfo> => storageService.getStorageInfo());

  ipcMain.handle('storage:retention-run', async (event): Promise<RetentionRunResult> => {
    requireUnlockedFor(event);
    const result = storageService.runRetention();
    auditLog.append(
      actorOfEvent(event),
      'retention_run',
      `清理 ${result.removedEvents} 条事件，释放 ${result.freedBytes} 字节`,
    );
    if (result.removedEvents + result.removedSnapshots + result.removedClips > 0) broadcastEventsChanged();
    return result;
  });

  ipcMain.handle('storage:backup-export', async (event): Promise<BackupExportResult> => {
    requireUnlockedFor(event);
    try {
      const filePath = await pickSaveJson(event, '导出备份', `安修卫士-备份-${timestampSlug()}.json`);
      if (!filePath) return { saved: false, canceled: true };
      const result = storageService.exportBackup(filePath, { includeSamples: false });
      if (result.saved) {
        auditLog.append(
          actorOfEvent(event),
          'backup_exported',
          `事件 ${result.events ?? 0} 条 · ${result.bytes ?? 0} 字节`,
        );
      }
      return result;
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('storage:backup-import', async (event): Promise<BackupImportResult> => {
    requireUnlockedFor(event);
    try {
      const filePath = await pickOpenJson(event, '选择备份文件');
      if (!filePath) return { imported: false, canceled: true };
      const result = storageService.importBackupFromFile(filePath);
      if (result.imported) {
        auditLog.append(
          actorOfEvent(event),
          'backup_imported',
          `事件 ${result.eventsCount ?? 0} 条`,
        );
        resetAnalysisSession();
        applyDutySettings(store.loadConfig());
        broadcastEventsChanged();
      }
      return result;
    } catch (error) {
      return { imported: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  /* ---------------- 误报样本库 ---------------- */

  ipcMain.handle('samples:summary', async () => storageService.getSampleSummary());

  ipcMain.handle('samples:add', async (event, eventId: unknown, note?: unknown): Promise<AddSampleResult> => {
    requireUnlockedFor(event);
    if (typeof eventId !== 'string' || !eventId) {
      return { saved: false, error: '事件不存在' };
    }
    const actor = actorOfEvent(event);
    const result = storageService.addSample(eventId, typeof note === 'string' ? note : undefined, actor);
    if (result.saved) {
      auditLog.append(actor, 'sample_added', `事件 ${eventId}`);
      broadcastEventsChanged();
    }
    return result;
  });

  ipcMain.handle('samples:export', async (event): Promise<ExportResult> => {
    requireUnlockedFor(event);
    try {
      const filePath = await pickSaveJson(event, '导出误报样本', `安修卫士-误报样本-${timestampSlug()}.json`);
      if (!filePath) return { saved: false, canceled: true };
      const result = storageService.exportSamples(filePath);
      if (result.saved) auditLog.append(actorOfEvent(event), 'samples_exported', '导出误报样本包');
      return result;
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('samples:clear', async (event): Promise<ClearSamplesResult> => {
    requireUnlockedFor(event);
    const result = storageService.clearSamples();
    auditLog.append(actorOfEvent(event), 'samples_cleared', `清除 ${result.removed} 条`);
    if (result.removed > 0) broadcastEventsChanged();
    return result;
  });

  /* ---------------- 管理锁定与审计 ---------------- */

  ipcMain.handle('security:state', async (event): Promise<SecurityState> => {
    const sid = sessionOf(event);
    let state = securityService.getState(sid);
    if (!state.pinSet && !state.actor) {
      securityService.unlock(sid, '', defaultActor());
      state = securityService.getState(sid);
    }
    return state;
  });

  ipcMain.handle(
    'security:set-pin',
    async (event, pin: unknown, currentPin?: unknown, actor?: unknown): Promise<SecurityResult> =>
      securityService.setPin(
        sessionOf(event),
        typeof pin === 'string' ? pin : '',
        typeof currentPin === 'string' ? currentPin : undefined,
        typeof actor === 'string' ? actor : undefined,
      ),
  );

  ipcMain.handle('security:clear-pin', async (event, pin: unknown): Promise<SecurityResult> =>
    securityService.clearPin(sessionOf(event), typeof pin === 'string' ? pin : ''),
  );

  ipcMain.handle(
    'security:unlock',
    async (event, pin: unknown, actor?: unknown): Promise<SecurityResult> =>
      securityService.unlock(
        sessionOf(event),
        typeof pin === 'string' ? pin : '',
        typeof actor === 'string' ? actor : undefined,
      ),
  );

  ipcMain.handle('security:lock', async (event): Promise<SecurityState> => securityService.lock(sessionOf(event)));

  ipcMain.handle('audit:list', async (_event, limit?: unknown): Promise<AuditRecord[]> =>
    auditLog.list(typeof limit === 'number' ? limit : 100),
  );

  /* ---------------- 通知 ---------------- */

  ipcMain.handle('notifications:test', async (event, channel: WebhookChannel): Promise<NotificationTestResult> => {
    requireUnlockedFor(event);
    if (!channel || typeof channel !== 'object') {
      return { ok: false, error: '通知渠道配置无效' };
    }
    const result = await notificationService.testChannel(channel);
    const label = typeof channel.name === 'string' && channel.name ? channel.name : '通知渠道';
    auditLog.append(
      actorOfEvent(event),
      result.ok ? 'notification_test' : 'notification_test_failed',
      `${label}${result.ok ? ' 测试成功' : ` 测试失败：${result.error || '未知错误'}`}`,
    );
    return result;
  });

  ipcMain.handle('app:open-data-dir', async (): Promise<void> => {
    try {
      await shell.openPath(store.dataDir);
    } catch (error) {
      console.warn('[main] 打开数据目录失败:', error);
    }
  });

  ipcMain.handle('vision:reset', async (): Promise<void> => {
    resetAnalysisSession();
  });

  ipcMain.handle('rtsp:start', async (event, url: string): Promise<RtspStartResult> => {
    const sender = event.sender;
    const send = (channel: 'rtsp:frame' | 'rtsp:status', payload: RtspFrame | RtspStatus): void => {
      if (!sender.isDestroyed()) sender.send(channel, payload);
    };
    resetAnalysisSession();
    const result = rtspStream.start(typeof url === 'string' ? url : '', {
      onFrame: (frame) => send('rtsp:frame', frame),
      onStatus: (status) => {
        if (!status.running) resetAnalysisSession();
        send('rtsp:status', status);
      },
    });
    if (result.ok) send('rtsp:status', { running: true });
    else send('rtsp:status', { running: false, error: result.error });
    return result;
  });

  ipcMain.handle('rtsp:stop', async (): Promise<void> => {
    rtspStream.stop();
    resetAnalysisSession();
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1180,
    minHeight: 760,
    backgroundColor: '#0b0f14',
    icon: resolveAppIconFile() ?? undefined,
    title: `${APP_NAME} · 汽修场地安全检测`,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    let minimizeToTray = false;
    try {
      minimizeToTray = store.loadConfig().duty.minimizeToTray === true;
    } catch {
      /* 配置读取失败时正常关闭 */
    }
    if (minimizeToTray && tray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.on('closed', () => {
    rtspStream?.stop();
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow?.webContents.getURL()) event.preventDefault();
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(join(__dirname, '../dist/index.html'));
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // 包括隐藏到托盘后的再次启动：只调用 focus() 不会让隐藏窗口显示，
    // 因此统一走 showMainWindow()（Linux 上托盘不可见时用户也能借此找回窗口）。
    showMainWindow();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    modelsDir = resolveModelsDir();
    store = new AppStore(resolveDataDir());
    auditLog = new AuditLog(store.dataDir);
    securityService = new SecurityService(store.dataDir, {
      auditLog,
      defaultActor: defaultActor(),
    });
    storageService = new StorageService(store, { auditLog });
    notificationService = new NotificationService();
    frameHealth = new FrameHealthMonitor();
    clipRecorder = new ClipRecorder({
      clipsDir: store.clipsDir,
      preMs: 3000,
      postMs: 3000,
      maxConcurrent: 2,
      onClipReady: (info) => {
        try {
          const webm = readFileSync(info.path);
          const updated = store.setEventClip(info.eventId, webm, info.durationMs);
          if (updated) broadcastEventsChanged();
        } catch (error) {
          console.error('[main] 写回短视频片段失败:', error);
        }
      },
      onError: (info) => {
        console.warn('[main] 短视频片段生成失败:', info.eventId, info.error);
      },
    });
    analyzer = new SafetyAnalyzer();
    visionClient = new VisionClient(modelsDir, join(__dirname, 'vision-worker.cjs'));
    rtspStream = new RtspStream();

    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(['media', 'videoCapture', 'audioCapture'].includes(permission));
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
      return ['media', 'videoCapture', 'audioCapture'].includes(permission);
    });

    setupIpc();
    createWindow();
    applyDutySettings(store.loadConfig());
    runAutoRetention();
    autoRetentionTimer = setInterval(runAutoRetention, 60 * 60 * 1000);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (autoRetentionTimer) {
      clearInterval(autoRetentionTimer);
      autoRetentionTimer = null;
    }
    rtspStream?.stop();
    clipRecorder?.dispose();
    visionClient?.dispose();
    globalShortcut.unregisterAll();
    muteShortcutRegistered = false;
    if (tray) {
      try {
        tray.destroy();
      } catch {
        /* 忽略 */
      }
      tray = null;
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

process.on('uncaughtException', (error) => {
  console.error('[main] uncaughtException:', error);
});

process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection:', reason);
});

// 显式引用，确保默认导出/配置类型在打包时不因 tree-shaking 而被误删
void normalizeConfig;
