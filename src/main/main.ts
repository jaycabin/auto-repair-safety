import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type {
  AppConfig,
  AppInfo,
  DetectRequest,
  DetectResult,
  EventRecord,
  ExportResult,
  ReviewStatus,
  RtspFrame,
  RtspStartResult,
  RtspStatus,
} from '../shared/types';
import { APP_NAME, APP_VERSION, normalizeConfig } from '../shared/defaults';
import { AppStore } from './store';
import { SafetyAnalyzer } from './analyzer';
import { VisionClient } from './visionClient';
import { RtspStream } from './rtsp';

app.setName('AutoRepairGuard');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let mainWindow: BrowserWindow | null = null;
let store: AppStore;
let analyzer: SafetyAnalyzer;
let visionClient: VisionClient;
let rtspStream: RtspStream;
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
    };
  });

  ipcMain.handle('config:get', async (): Promise<AppConfig> => store.loadConfig());

  ipcMain.handle('config:save', async (_event, input: AppConfig): Promise<AppConfig> => {
    const previous = store.loadConfig();
    const saved = store.saveConfig(input);
    if (previous.activeCameraId !== saved.activeCameraId || !sameSource(previous.activeSource, saved.activeSource)) {
      resetAnalysisSession();
    }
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
        const raw = await visionClient.detect(jpeg);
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
        const analysis = analyzer.analyze({
          raw,
          now,
          config: {
            cameraId: camera.id,
            cameraName: camera.name,
            zones: camera.zones,
            rules: camera.rules,
            sensitivity: config.general.sensitivity,
          },
        });
        const savedEvents: EventRecord[] = [];
        for (const event of analysis.events) {
          try {
            savedEvents.push(store.addEvent(event, jpeg));
          } catch (error) {
            console.error('[main] 保存事件失败:', error);
            savedEvents.push(event);
          }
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
    async (_event, id: string, status: ReviewStatus, note?: string): Promise<EventRecord | null> => {
      if (typeof id !== 'string' || !['open', 'confirmed', 'false_positive'].includes(status)) return null;
      return store.updateReview(id, status, typeof note === 'string' ? note : undefined);
    },
  );

  ipcMain.handle('events:clear', async (): Promise<void> => {
    store.clearEvents();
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
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    modelsDir = resolveModelsDir();
    store = new AppStore(resolveDataDir());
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

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    rtspStream?.stop();
    visionClient?.dispose();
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
