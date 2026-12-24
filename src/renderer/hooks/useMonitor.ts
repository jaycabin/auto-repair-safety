import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type {
  AppConfig,
  AutoRepairApi,
  CameraProfile,
  DetectRequest,
  EventRecord,
  FrameHealth,
  PersonAnalysis,
  RtspFrame,
  RtspStartResult,
  RtspStatus,
  SourceConfig,
} from '../../shared/types';
import { DEMO_H, DEMO_W, renderDemoScene } from '../lib/demoScene';
import { primeAudio } from '../lib/audio';
import { describeMediaError, friendlyError } from '../lib/format';
import { normalizeSceneBoxes, type SceneDetectionBox } from '../lib/overlayModel';

export type SourceMode = 'webcam' | 'file' | 'rtsp' | 'demo';
export type RtspState = 'idle' | 'connecting' | 'running' | 'error';

export const SOURCE_MODE_LABEL: Record<SourceMode, string> = {
  webcam: '本机摄像头',
  file: '本地视频',
  rtsp: 'RTSP 网络摄像头',
  demo: '演示画面',
};

export interface FrameSize {
  width: number;
  height: number;
}

export interface MonitorController {
  videoRef: RefObject<HTMLVideoElement | null>;
  demoCanvasRef: RefObject<HTMLCanvasElement | null>;
  sourceMode: SourceMode;
  sourceLabel: string;
  changeSourceMode: (mode: SourceMode) => Promise<void>;
  deviceId: string;
  devices: MediaDeviceInfo[];
  refreshDevices: () => Promise<void>;
  selectDevice: (deviceId: string) => Promise<void>;
  fileName: string | null;
  selectFile: (file: File) => Promise<void>;
  rtspUrl: string;
  setRtspUrl: (url: string) => void;
  rtspFrame: RtspFrame | null;
  rtspState: RtspState;
  running: boolean;
  starting: boolean;
  sourceError: string | null;
  clearSourceError: () => void;
  detectError: string | null;
  persons: PersonAnalysis[];
  /** 当前帧的车辆/火焰/烟雾场景框（t6 `DetectResult.sceneBoxes`；规则关闭时为空） */
  sceneBoxes: SceneDetectionBox[];
  frameSize: FrameSize;
  latencyMs: number | null;
  inferenceMs: number | null;
  fps: number;
  modelReady: boolean;
  frameHealth: FrameHealth | null;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  clearOverlay: () => void;
  captureSnapshot: () => string | null;
  setDetectionPaused: (paused: boolean) => void;
}

export interface UseMonitorOptions {
  api: AutoRepairApi;
  isDemo: boolean;
  config: AppConfig | null;
  camera: CameraProfile | null;
  onNewEvents: (events: EventRecord[]) => void;
  onEventsRefresh: () => void;
  onSourcePersist?: (source: SourceConfig) => void;
}

/** 同一 API 实例只注册一次 RTSP 回调，避免 StrictMode / 重复挂载造成重复监听 */
const rtspRegistered = new WeakSet<object>();

/** 保存的摄像头 deviceId 在换机/换 OS 后可能失效（Chromium deviceId 不稳定）。 */
function isStaleCameraDeviceError(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'OverconstrainedError' || name === 'NotFoundError';
}

function waitForVideoReady(video: HTMLVideoElement, timeoutMs = 9000): Promise<void> {
  if (video.readyState >= 2 && video.videoWidth > 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let done = false;
    let timer = 0;
    function onLoaded() {
      if (video.readyState >= 2 && video.videoWidth > 0) finish(() => resolve());
    }
    function onError() {
      finish(() =>
        reject(new Error('无法读取视频画面，可能是视频编码格式不受支持或文件已损坏。')),
      );
    }
    function cleanup() {
      window.clearTimeout(timer);
      video.removeEventListener('loadeddata', onLoaded);
      video.removeEventListener('canplay', onLoaded);
      video.removeEventListener('error', onError);
    }
    function finish(fn: () => void) {
      if (done) return;
      done = true;
      cleanup();
      fn();
    }
    video.addEventListener('loadeddata', onLoaded);
    video.addEventListener('canplay', onLoaded);
    video.addEventListener('error', onError);
    timer = window.setTimeout(() => {
      if (video.readyState >= 2 && video.videoWidth > 0) finish(() => resolve());
      else finish(() => reject(new Error('视频源加载超时，请检查设备或文件后重试。')));
    }, timeoutMs);
  });
}

export function useMonitor(options: UseMonitorOptions): MonitorController {
  const { api, isDemo, config, camera, onNewEvents, onEventsRefresh, onSourcePersist } = options;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const demoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rtspImgRef = useRef<HTMLImageElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileUrlRef = useRef<string | null>(null);
  const devicesRef = useRef<MediaDeviceInfo[]>([]);
  const sourceInitRef = useRef(false);

  const [sourceMode, setSourceModeState] = useState<SourceMode>(() => (isDemo ? 'demo' : 'webcam'));
  const [deviceId, setDeviceIdState] = useState('');
  const [devices, setDevicesState] = useState<MediaDeviceInfo[]>([]);
  const [fileName, setFileNameState] = useState<string | null>(null);
  const [rtspUrl, setRtspUrlState] = useState('');
  const [rtspFrame, setRtspFrameState] = useState<RtspFrame | null>(null);
  const [rtspState, setRtspStateState] = useState<RtspState>('idle');
  const [running, setRunningState] = useState(false);
  const [starting, setStartingState] = useState(false);
  const [sourceError, setSourceErrorState] = useState<string | null>(null);
  const [detectError, setDetectErrorState] = useState<string | null>(null);
  const [persons, setPersons] = useState<PersonAnalysis[]>([]);
  const [sceneBoxes, setSceneBoxes] = useState<SceneDetectionBox[]>([]);
  const [frameSize, setFrameSizeState] = useState<FrameSize>({ width: 1280, height: 720 });
  const [latencyMs, setLatencyState] = useState<number | null>(null);
  const [inferenceMs, setInferenceState] = useState<number | null>(null);
  const [fps, setFpsState] = useState(0);
  const [modelReady, setModelReadyState] = useState(false);
  const [frameHealth, setFrameHealthState] = useState<FrameHealth | null>(null);

  // 供异步流程读取的最新值
  const sourceModeRef = useRef<SourceMode>(sourceMode);
  const deviceIdRef = useRef(deviceId);
  const fileNameRef = useRef<string | null>(fileName);
  const rtspUrlRef = useRef(rtspUrl);
  const runningRef = useRef(false);
  const startingRef = useRef(false);
  const pausedRef = useRef(false);
  const inFlightRef = useRef(false);
  const sessionRef = useRef(0);
  const frameSeqRef = useRef(0);
  const fpsStampsRef = useRef<number[]>([]);
  const demoPaintedRef = useRef(false);
  const rtspStoppingRef = useRef(false);
  const rtspShouldRunRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const startInternalRef = useRef<(mode: SourceMode, override?: { deviceId?: string }) => Promise<void>>(
    async () => undefined,
  );
  const scheduleRtspReconnectRef = useRef<() => void>(() => undefined);
  const configRef = useRef(config);
  const cameraRef = useRef(camera);
  const isDemoRef = useRef(isDemo);
  const apiRef = useRef(api);
  const newEventsRef = useRef(onNewEvents);
  const eventsRefreshRef = useRef(onEventsRefresh);
  const persistSourceRef = useRef(onSourcePersist);

  sourceModeRef.current = sourceMode;
  deviceIdRef.current = deviceId;
  fileNameRef.current = fileName;
  rtspUrlRef.current = rtspUrl;
  configRef.current = config;
  cameraRef.current = camera;
  isDemoRef.current = isDemo;
  apiRef.current = api;
  newEventsRef.current = onNewEvents;
  eventsRefreshRef.current = onEventsRefresh;
  persistSourceRef.current = onSourcePersist;

  const applyFrameSize = useCallback((size: FrameSize) => {
    if (!size.width || !size.height) return;
    setFrameSizeState((prev) =>
      prev.width === size.width && prev.height === size.height ? prev : { ...size },
    );
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const list = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = list.filter((d) => d.kind === 'videoinput');
      devicesRef.current = videoInputs;
      setDevicesState(videoInputs);
    } catch {
      /* 无权限/无设备时保持原列表 */
    }
  }, []);

  /* ---------------- 视频源初始化（真实模式恢复上次源） ---------------- */
  useEffect(() => {
    if (!config || sourceInitRef.current) return;
    sourceInitRef.current = true;
    if (isDemo) {
      sourceModeRef.current = 'demo';
      setSourceModeState('demo');
      return;
    }
    const saved = camera?.source ?? config.activeSource;
    if (!saved) return;
    if (saved.type === 'webcam') {
      sourceModeRef.current = 'webcam';
      setSourceModeState('webcam');
      if (saved.deviceId) {
        deviceIdRef.current = saved.deviceId;
        setDeviceIdState(saved.deviceId);
      }
    } else if (saved.type === 'rtsp') {
      sourceModeRef.current = 'rtsp';
      setSourceModeState('rtsp');
      if (saved.url) {
        rtspUrlRef.current = saved.url;
        setRtspUrlState(saved.url);
      }
    } else if (saved.type === 'file') {
      sourceModeRef.current = 'file';
      setSourceModeState('file');
    }
  }, [config, isDemo]);

  /* 切换工位时恢复该工位保存的视频源（App 在真实模式下会先停止当前视频源）。 */
  const cameraSwitchRef = useRef(camera?.id ?? '');
  useEffect(() => {
    const id = camera?.id ?? '';
    if (!id || id === cameraSwitchRef.current) return;
    cameraSwitchRef.current = id;
    setSourceErrorState(null);
    setDetectErrorState(null);
    setRtspFrameState(null);
    setFrameHealthState(null);
    if (isDemo) {
      sourceModeRef.current = 'demo';
      setSourceModeState('demo');
      setRtspStateState('idle');
      return;
    }
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        /* 忽略 */
      }
      video.srcObject = null;
      video.removeAttribute('src');
    }
    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      streamRef.current = null;
    }
    if (fileUrlRef.current) {
      try {
        URL.revokeObjectURL(fileUrlRef.current);
      } catch {
        /* 忽略 */
      }
      fileUrlRef.current = null;
    }
    rtspImgRef.current = null;
    setFileNameState(null);
    setRtspStateState('idle');
    const saved = camera?.source ?? null;
    if (saved?.type === 'rtsp') {
      sourceModeRef.current = 'rtsp';
      setSourceModeState('rtsp');
      rtspUrlRef.current = saved.url ?? '';
      setRtspUrlState(saved.url ?? '');
      deviceIdRef.current = '';
      setDeviceIdState('');
    } else if (saved?.type === 'file') {
      sourceModeRef.current = 'file';
      setSourceModeState('file');
      rtspUrlRef.current = '';
      setRtspUrlState('');
      deviceIdRef.current = '';
      setDeviceIdState('');
    } else {
      sourceModeRef.current = 'webcam';
      setSourceModeState('webcam');
      rtspUrlRef.current = '';
      setRtspUrlState('');
      const nextDevice = saved?.type === 'webcam' ? saved.deviceId ?? '' : '';
      deviceIdRef.current = nextDevice;
      setDeviceIdState(nextDevice);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera?.id, isDemo]);

  useEffect(() => {
    void refreshDevices();
    if (!navigator.mediaDevices?.addEventListener) return undefined;
    const onChange = () => {
      void refreshDevices();
    };
    navigator.mediaDevices.addEventListener('devicechange', onChange);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', onChange);
  }, [refreshDevices]);

  /* ---------------- 帧捕获 ---------------- */
  const captureSourceToCanvas = useCallback(
    (maxWidth: number, quality: number): string | null => {
      const mode = sourceModeRef.current;
      let drawable: CanvasImageSource | null = null;
      let sourceW = 0;
      let sourceH = 0;
      if (mode === 'webcam' || mode === 'file') {
        const video = videoRef.current;
        if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
        drawable = video;
        sourceW = video.videoWidth;
        sourceH = video.videoHeight;
      } else if (mode === 'rtsp') {
        const img = rtspImgRef.current;
        if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return null;
        drawable = img;
        sourceW = img.naturalWidth;
        sourceH = img.naturalHeight;
      } else if (mode === 'demo') {
        const canvas = demoCanvasRef.current;
        if (!canvas || !demoPaintedRef.current) return null;
        drawable = canvas;
        sourceW = canvas.width;
        sourceH = canvas.height;
      }
      if (!drawable || !sourceW || !sourceH) return null;
      try {
        const canvas = captureCanvasRef.current ?? document.createElement('canvas');
        captureCanvasRef.current = canvas;
        const targetW = Math.max(1, Math.min(maxWidth, sourceW));
        const targetH = Math.max(1, Math.round((targetW * sourceH) / sourceW));
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(drawable, 0, 0, targetW, targetH);
        return canvas.toDataURL('image/jpeg', quality);
      } catch {
        return null;
      }
    },
    [],
  );

  const captureSnapshot = useCallback(
    () => captureSourceToCanvas(1280, 0.86),
    [captureSourceToCanvas],
  );

  /* ---------------- RTSP 断线自动重连 ---------------- */
  const clearRtspReconnect = useCallback(() => {
    if (reconnectTimerRef.current != null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const scheduleRtspReconnect = useCallback(() => {
    if (reconnectTimerRef.current != null) return;
    if (!rtspShouldRunRef.current || sourceModeRef.current !== 'rtsp') return;
    const attempt = reconnectAttemptRef.current + 1;
    reconnectAttemptRef.current = attempt;
    const delay = Math.min(30000, 2000 * 2 ** Math.min(attempt - 1, 4));
    setSourceErrorState(`RTSP 连接中断，正在重连（第 ${attempt} 次，${Math.round(delay / 1000)} 秒后）…`);
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (!rtspShouldRunRef.current || sourceModeRef.current !== 'rtsp') return;
      if (startingRef.current || runningRef.current) return;
      void startInternalRef.current('rtsp')
        .then(() => {
          if (runningRef.current) reconnectAttemptRef.current = 0;
        })
        .catch(() => {
          if (rtspShouldRunRef.current) scheduleRtspReconnectRef.current();
        });
    }, delay);
  }, []);

  scheduleRtspReconnectRef.current = scheduleRtspReconnect;

  /* ---------------- 检测循环（按 analysisFps 调度，避免请求堆叠） ---------------- */
  const runDetectionRef = useRef<() => Promise<void>>(async () => undefined);
  runDetectionRef.current = async () => {
    const currentApi = apiRef.current;
    const cam = cameraRef.current;
    if (!currentApi || !cam) return;
    const session = sessionRef.current;
    const jpegDataUrl = captureSourceToCanvas(640, 0.72);
    if (!jpegDataUrl) return;
    const startedAt = performance.now();
    const healthSource: DetectRequest['source'] =
      sourceModeRef.current === 'webcam'
        ? 'webcam'
        : sourceModeRef.current === 'rtsp'
          ? 'rtsp'
          : 'file';
    const request: DetectRequest = {
      cameraId: cam.id,
      frameId: `frame-${session}-${++frameSeqRef.current}`,
      jpegDataUrl,
      timestamp: Date.now(),
      source: healthSource,
    };
    try {
      const result = await currentApi.detect(request);
      if (sessionRef.current !== session) return;
      const elapsed = performance.now() - startedAt;
      if (!result.ok) {
        setDetectErrorState(result.error || '检测失败，请检查主进程与模型状态。');
        setFrameHealthState(null);
        return;
      }
      setDetectErrorState(null);
      setModelReadyState(true);
      setFrameHealthState(result.frameHealth ?? null);
      setPersons(Array.isArray(result.persons) ? result.persons : []);
      // 逐帧场景框（t6 共享契约）：主进程按规则/档位/阈值过滤；旧主进程缺省时回退为空数组
      setSceneBoxes(normalizeSceneBoxes(result.sceneBoxes));
      const roundTrip =
        typeof result.timings?.roundTripMs === 'number' ? result.timings.roundTripMs : elapsed;
      setLatencyState(Math.max(0, Math.round(roundTrip)));
      setInferenceState(
        typeof result.timings?.inferenceMs === 'number'
          ? Math.max(0, Math.round(result.timings.inferenceMs))
          : null,
      );
      const nowP = performance.now();
      const stamps = [...fpsStampsRef.current.filter((t) => nowP - t < 2200), nowP];
      fpsStampsRef.current = stamps;
      setFpsState(stamps.length / 2.2);
      if (result.events && result.events.length > 0) {
        newEventsRef.current(result.events);
        eventsRefreshRef.current();
      }
    } catch (error) {
      if (sessionRef.current !== session) return;
      setDetectErrorState(friendlyError(error, '检测请求失败，请检查主进程/模型状态。'));
      setFrameHealthState(null);
    }
  };

  const analysisFps = config?.general.analysisFps ?? 3;
  useEffect(() => {
    if (!running) return undefined;
    let cancelled = false;
    let timer = 0;
    const interval = 1000 / Math.max(1, Math.min(8, analysisFps));
    const tick = async () => {
      if (cancelled) return;
      const started = performance.now();
      if (!pausedRef.current && !inFlightRef.current) {
        inFlightRef.current = true;
        try {
          await runDetectionRef.current();
        } finally {
          inFlightRef.current = false;
        }
      }
      if (cancelled) return;
      const wait = Math.max(30, interval - (performance.now() - started));
      timer = window.setTimeout(() => {
        void tick();
      }, wait);
    };
    timer = window.setTimeout(() => {
      void tick();
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [running, analysisFps]);

  /* ---------------- 演示画面渲染循环 ---------------- */
  useEffect(() => {
    if (!running || sourceMode !== 'demo' || !isDemo) return undefined;
    let raf = 0;
    let stopped = false;
    const draw = () => {
      if (stopped) return;
      try {
        const canvas = demoCanvasRef.current;
        if (canvas) {
          const ctx = canvas.getContext('2d');
          if (ctx) {
            if (canvas.width !== DEMO_W) canvas.width = DEMO_W;
            if (canvas.height !== DEMO_H) canvas.height = DEMO_H;
            renderDemoScene(ctx, DEMO_W, DEMO_H, Date.now(), cameraRef.current?.zones ?? []);
            demoPaintedRef.current = true;
          }
        }
      } catch {
        // 单帧绘制异常不应终止演示循环；下一帧会重新尝试
      }
      raf = window.requestAnimationFrame(draw);
    };
    raf = window.requestAnimationFrame(draw);
    return () => {
      stopped = true;
      window.cancelAnimationFrame(raf);
    };
  }, [running, sourceMode, isDemo]);

  /* ---------------- RTSP 回调注册（全局一次） ---------------- */
  useEffect(() => {
    if (!api.onRtspFrame || !api.onRtspStatus) return;
    if (rtspRegistered.has(api)) return;
    rtspRegistered.add(api);
    api.onRtspFrame((frame: RtspFrame) => {
      if (sourceModeRef.current !== 'rtsp' || !runningRef.current) return;
      setRtspFrameState(frame);
      if (frame.width && frame.height) {
        applyFrameSize({ width: frame.width, height: frame.height });
      }
      try {
        const img = new Image();
        img.onload = () => {
          if (sourceModeRef.current === 'rtsp') rtspImgRef.current = img;
        };
        img.onerror = () => undefined;
        img.src = frame.dataUrl;
      } catch {
        /* 忽略单帧解码问题 */
      }
    });
    api.onRtspStatus((status: RtspStatus) => {
      if (sourceModeRef.current !== 'rtsp') return;
      if (status.error) {
        setSourceErrorState(status.error);
        setRtspStateState('error');
      }
      if (status.running) {
        setRtspStateState('running');
        if (!status.error) setSourceErrorState((prev) => (prev && runningRef.current ? prev : null));
        return;
      }
      setRtspStateState(status.error ? 'error' : 'idle');
      if (runningRef.current && !rtspStoppingRef.current) {
        sessionRef.current += 1;
        runningRef.current = false;
        setRunningState(false);
        setStartingState(false);
        startingRef.current = false;
        setPersons([]);
        setSceneBoxes([]);
        setFpsState(0);
        setLatencyState(null);
        setInferenceState(null);
        setModelReadyState(false);
        setFrameHealthState(null);
        fpsStampsRef.current = [];
        rtspShouldRunRef.current = true;
        setRtspStateState('connecting');
        setSourceErrorState(status.error || 'RTSP 视频流已断开');
        scheduleRtspReconnectRef.current();
      }
    });
  }, [api, applyFrameSize]);

  /* ---------------- 启动 / 停止 ---------------- */
  const stopInternal = useCallback(async () => {
    const mode = sourceModeRef.current;
    rtspShouldRunRef.current = false;
    clearRtspReconnect();
    reconnectAttemptRef.current = 0;
    sessionRef.current += 1;
    runningRef.current = false;
    startingRef.current = false;
    inFlightRef.current = false;
    pausedRef.current = false;
    setRunningState(false);
    setStartingState(false);
    setPersons([]);
    setSceneBoxes([]);
    setFpsState(0);
    setLatencyState(null);
    setInferenceState(null);
    setModelReadyState(false);
    setFrameHealthState(null);
    setDetectErrorState(null);
    fpsStampsRef.current = [];
    demoPaintedRef.current = false;

    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      streamRef.current = null;
    }
    const video = videoRef.current;
    if (video && (mode === 'webcam' || mode === 'file')) {
      try {
        video.pause();
      } catch {
        /* 忽略 */
      }
    }
    if (mode === 'webcam' && video) {
      video.srcObject = null;
    }
    if (mode === 'file' && video) {
      video.srcObject = null;
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        /* 忽略 */
      }
    }
    if (mode === 'rtsp') {
      rtspStoppingRef.current = true;
      try {
        await apiRef.current.stopRtsp();
      } catch {
        /* 忽略 */
      }
      rtspStoppingRef.current = false;
      rtspImgRef.current = null;
      setRtspFrameState(null);
      setRtspStateState('idle');
    }
    // 停止后清空主进程 analyzer 的跟踪、确认计时与冷却，避免跨视频源沿用旧状态
    try {
      await apiRef.current.resetVisionSession?.();
    } catch {
      /* 忽略重置失败：不阻塞停止流程 */
    }
  }, [clearRtspReconnect]);

  const startInternal = useCallback(
    async (mode: SourceMode, override?: { deviceId?: string }) => {
      if (startingRef.current || runningRef.current) return;
      if (mode === 'demo' && !isDemoRef.current) return;
      const currentApi = apiRef.current;
      if (!currentApi) return;
      startingRef.current = true;
      setStartingState(true);
      // 每次启动新视频源前重置主进程 analyzer 的轨迹/确认计时/冷却（失败不阻塞启动）
      try {
        await currentApi.resetVisionSession?.();
      } catch {
        /* 忽略重置失败 */
      }
      setSourceErrorState(null);
      setDetectErrorState(null);
      setFrameHealthState(null);
      setPersons([]);
      setSceneBoxes([]);
      setFpsState(0);
      setLatencyState(null);
      setInferenceState(null);
      setModelReadyState(false);
      fpsStampsRef.current = [];
      demoPaintedRef.current = false;
      const session = ++sessionRef.current;
      let startedOk = false;

      try {
        if (mode === 'demo') {
          const canvas = demoCanvasRef.current;
          if (!canvas) throw new Error('演示画面组件尚未就绪，请稍后重试。');
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('无法创建演示画布。');
          if (canvas.width !== DEMO_W) canvas.width = DEMO_W;
          if (canvas.height !== DEMO_H) canvas.height = DEMO_H;
          renderDemoScene(ctx, DEMO_W, DEMO_H, Date.now(), cameraRef.current?.zones ?? []);
          demoPaintedRef.current = true;
          applyFrameSize({ width: DEMO_W, height: DEMO_H });
          setRtspStateState('idle');
        } else if (mode === 'webcam') {
          if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error('当前环境不支持摄像头采集（需要安全上下文）。');
          }
          const video = videoRef.current;
          if (!video) throw new Error('视频显示组件尚未就绪，请稍后重试。');
          let targetDeviceId = override?.deviceId ?? deviceIdRef.current;
          let stream: MediaStream;
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: false,
              video: targetDeviceId ? { deviceId: { exact: targetDeviceId } } : true,
            });
          } catch (error) {
            // 仅在“自动恢复保存的设备”且设备已不存在时退回默认摄像头；用户
            // 本次手动选择的设备失败仍如实报错，不偷偷换设备。
            if (!targetDeviceId || override?.deviceId || !isStaleCameraDeviceError(error)) throw error;
            targetDeviceId = '';
            deviceIdRef.current = '';
            stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
          }
          streamRef.current = stream;
          if (session !== sessionRef.current) {
            for (const track of stream.getTracks()) track.stop();
            streamRef.current = null;
            return;
          }
          video.srcObject = stream;
          video.muted = true;
          video.loop = false;
          const ready = waitForVideoReady(video);
          await ready;
          if (session !== sessionRef.current) {
            for (const track of stream.getTracks()) track.stop();
            streamRef.current = null;
            video.srcObject = null;
            return;
          }
          try {
            await video.play();
          } catch {
            throw new Error('无法播放摄像头画面，请检查设备是否被占用。');
          }
          applyFrameSize({
            width: video.videoWidth || 1280,
            height: video.videoHeight || 720,
          });
          void refreshDevices();
          const deviceLabel =
            devicesRef.current.find((d) => d.deviceId === targetDeviceId)?.label ||
            targetDeviceId ||
            '本机摄像头';
          if (!isDemoRef.current) {
            persistSourceRef.current?.({
              type: 'webcam',
              deviceId: targetDeviceId || undefined,
              label: deviceLabel,
            });
          }
        } else if (mode === 'file') {
          const url = fileUrlRef.current;
          if (!url) throw new Error('请先选择一个本地视频文件。');
          const video = videoRef.current;
          if (!video) throw new Error('视频显示组件尚未就绪，请稍后重试。');
          video.srcObject = null;
          video.muted = true;
          video.loop = true;
          const ready = waitForVideoReady(video);
          video.src = url;
          await ready;
          if (session !== sessionRef.current) return;
          try {
            await video.play();
          } catch {
            throw new Error('无法播放该视频文件，请尝试其他格式。');
          }
          applyFrameSize({
            width: video.videoWidth || 1280,
            height: video.videoHeight || 720,
          });
          if (!isDemoRef.current) {
            persistSourceRef.current?.({
              type: 'file',
              fileName: fileNameRef.current ?? undefined,
              label: fileNameRef.current ?? '本地视频',
            });
          }
        } else if (mode === 'rtsp') {
          const url = rtspUrlRef.current.trim();
          if (!url) {
            throw new Error('请输入 RTSP 地址（例如 rtsp://192.168.1.10:554/stream1）。');
          }
          if (!/^rtsps?:\/\//i.test(url)) {
            throw new Error('RTSP 地址需以 rtsp:// 或 rtsps:// 开头。');
          }
          setRtspStateState('connecting');
          setRtspFrameState(null);
          rtspImgRef.current = null;
          let result: RtspStartResult;
          try {
            result = await currentApi.startRtsp(url);
          } catch (error) {
            throw new Error(
              `RTSP 连接失败：${friendlyError(error, '请检查地址与内置 FFmpeg 是否可用')}`,
            );
          }
          if (session !== sessionRef.current) {
            try {
              await currentApi.stopRtsp();
            } catch {
              /* 忽略 */
            }
            return;
          }
          if (!result.ok) {
            throw new Error(result.error || 'RTSP 连接失败，请检查地址与内置 FFmpeg 是否可用。');
          }
          setRtspStateState('running');
          if (!isDemoRef.current) {
            persistSourceRef.current?.({
              type: 'rtsp',
              url,
              label: 'RTSP 网络摄像头',
            });
          }
        } else {
          throw new Error('未知的视频源类型。');
        }

        if (session !== sessionRef.current) return;
        startedOk = true;
        runningRef.current = true;
        setRunningState(true);
        if (mode === 'rtsp') {
          rtspShouldRunRef.current = true;
          reconnectAttemptRef.current = 0;
        }
      } catch (error) {
        if (mode === 'webcam') {
          const stream = streamRef.current;
          if (stream) {
            for (const track of stream.getTracks()) track.stop();
            streamRef.current = null;
          }
          if (videoRef.current) videoRef.current.srcObject = null;
        }
        if (mode === 'file') {
          const video = videoRef.current;
          if (video) {
            try {
              video.pause();
            } catch {
              /* 忽略 */
            }
            video.removeAttribute('src');
            try {
              video.load();
            } catch {
              /* 忽略 */
            }
          }
        }
        if (mode === 'rtsp') {
          rtspStoppingRef.current = true;
          try {
            await currentApi.stopRtsp();
          } catch {
            /* 忽略 */
          }
          rtspStoppingRef.current = false;
          setRtspStateState('error');
        }
        if (session === sessionRef.current) {
          runningRef.current = false;
          setRunningState(false);
          setSourceErrorState(
            mode === 'webcam'
              ? describeMediaError(error)
              : friendlyError(error, '视频源启动失败，请检查设备或输入后重试。'),
          );
        }
      } finally {
        if (session === sessionRef.current) {
          startingRef.current = false;
          setStartingState(false);
        }
        if (!startedOk) {
          // 保持 ref 与 state 一致
          runningRef.current = false;
        }
      }
    },
    [applyFrameSize, clearRtspReconnect, refreshDevices],
  );

  startInternalRef.current = startInternal;

  const start = useCallback(async () => {
    if (startingRef.current || runningRef.current) return;
    primeAudio();
    if (sourceModeRef.current === 'rtsp') {
      clearRtspReconnect();
      reconnectAttemptRef.current = 0;
    }
    await startInternal(sourceModeRef.current);
  }, [clearRtspReconnect, startInternal]);

  const stop = useCallback(async () => {
    if (startingRef.current) return;
    await stopInternal();
    setSourceErrorState(null);
    setDetectErrorState(null);
    if (rtspState === 'error') setRtspStateState('idle');
  }, [rtspState, stopInternal]);

  const changeSourceMode = useCallback(
    async (mode: SourceMode) => {
      if (startingRef.current || mode === sourceModeRef.current) return;
      if (mode === 'demo' && !isDemoRef.current) return;
      if (runningRef.current) {
        await stopInternal();
      }
      if (mode !== 'rtsp') {
        rtspShouldRunRef.current = false;
        clearRtspReconnect();
        reconnectAttemptRef.current = 0;
      }
      sourceModeRef.current = mode;
      setSourceModeState(mode);
      setSourceErrorState(null);
      setDetectErrorState(null);
      if (mode !== 'rtsp') setRtspStateState('idle');
    },
    [clearRtspReconnect, stopInternal],
  );

  const selectDevice = useCallback(
    async (id: string) => {
      if (startingRef.current) return;
      deviceIdRef.current = id;
      setDeviceIdState(id);
      if (runningRef.current && sourceModeRef.current === 'webcam') {
        await stopInternal();
        await startInternal('webcam', { deviceId: id });
      }
    },
    [startInternal, stopInternal],
  );

  const selectFile = useCallback(
    async (file: File) => {
      if (startingRef.current) return;
      if (runningRef.current) {
        await stopInternal();
      }
      if (fileUrlRef.current) {
        try {
          URL.revokeObjectURL(fileUrlRef.current);
        } catch {
          /* 忽略 */
        }
      }
      const url = URL.createObjectURL(file);
      fileUrlRef.current = url;
      fileNameRef.current = file.name;
      setFileNameState(file.name);
      sourceModeRef.current = 'file';
      setSourceModeState('file');
      setSourceErrorState(null);
    },
    [stopInternal],
  );

  const setRtspUrl = useCallback((url: string) => {
    rtspUrlRef.current = url;
    setRtspUrlState(url);
  }, []);

  const setDetectionPaused = useCallback((paused: boolean) => {
    pausedRef.current = paused;
  }, []);

  const clearOverlay = useCallback(() => {
    setPersons([]);
    setSceneBoxes([]);
    setDetectErrorState(null);
  }, []);

  const clearSourceError = useCallback(() => setSourceErrorState(null), []);

  /* 卸载清理 */
  useEffect(() => {
    return () => {
      runningRef.current = false;
      rtspShouldRunRef.current = false;
      if (reconnectTimerRef.current != null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      sessionRef.current += 1;
      const stream = streamRef.current;
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        streamRef.current = null;
      }
      const video = videoRef.current;
      if (video) {
        try {
          video.pause();
        } catch {
          /* 忽略 */
        }
        video.srcObject = null;
      }
      if (fileUrlRef.current) {
        try {
          URL.revokeObjectURL(fileUrlRef.current);
        } catch {
          /* 忽略 */
        }
        fileUrlRef.current = null;
      }
      if (sourceModeRef.current === 'rtsp' || rtspImgRef.current) {
        void apiRef.current?.stopRtsp?.().catch(() => undefined);
      }
    };
  }, []);

  return {
    videoRef,
    demoCanvasRef,
    sourceMode,
    sourceLabel: SOURCE_MODE_LABEL[sourceMode],
    changeSourceMode,
    deviceId,
    devices,
    refreshDevices,
    selectDevice,
    fileName,
    selectFile,
    rtspUrl,
    setRtspUrl,
    rtspFrame,
    rtspState,
    running,
    starting,
    sourceError,
    clearSourceError,
    detectError,
    persons,
    sceneBoxes,
    frameSize,
    latencyMs,
    inferenceMs,
    fps,
    modelReady,
    frameHealth,
    start,
    stop,
    clearOverlay,
    captureSnapshot,
    setDetectionPaused,
  };
}
