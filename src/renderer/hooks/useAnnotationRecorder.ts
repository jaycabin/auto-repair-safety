import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { AutoRepairApi } from '../../shared/types';
import type { ToastKind } from '../appTypes';
import { drawAnnotationFrame, type AnnotationFrameData } from '../lib/annotationRenderer';
import {
  ANNOTATION_CAPTURE_FPS,
  RECORDING_MIN_CHECK_WALL_MS,
  annotationCanvasSize,
  defaultAnnotatedVideoName,
  formatRecordingClock,
  formatVideoBytes,
  isAnnotationRecorderSupported,
  isLocalVideoAtEnd,
  pickWebmMimeType,
  probeWebmDurationMs,
  validateRecordingDuration,
} from '../lib/annotationRecorder';
import type { SourceMode } from './useMonitor';

export type AnnotationRecorderPhase = 'idle' | 'recording' | 'exporting';

export interface AnnotationRecorderOptions {
  api: AutoRepairApi;
  /** 当前画面尺寸（与 LiveOverlay 相同的归一化坐标基准） */
  frameSize: { width: number; height: number };
  /** 读取当前画面与检测数据；每 100ms 绘制一帧到录制画布 */
  getFrame: () => {
    source: CanvasImageSource | null;
    data: Omit<AnnotationFrameData, 'width' | 'height'>;
  };
  videoRef: RefObject<HTMLVideoElement | null>;
  sourceMode: SourceMode;
  running: boolean;
  active: boolean;
  /** 允许开始录制：监控运行中、未在区域编辑、画面已就绪 */
  canRecord: boolean;
  cameraName: string;
  /** 浏览器演示模式：无主进程转码，下载的是 WebM 原文件 */
  isDemo: boolean;
  notify: (kind: ToastKind, message: string) => void;
}

export interface AnnotationRecorderController {
  supported: boolean;
  phase: AnnotationRecorderPhase;
  recording: boolean;
  /** 正在录制或正在生成 MP4（含保存对话框）：用于防重复点击 */
  busy: boolean;
  elapsedMs: number;
  elapsedLabel: string;
  start: () => void;
  stopAndExport: () => void;
  cancel: () => void;
}

/**
 * 标注视频录制：把「原始画面 + 标注」逐帧绘制到离屏 Canvas，用
 * `canvas.captureStream(10)`（自动捕获、由浏览器媒体时钟驱动帧时间戳）+ MediaRecorder
 * 录制为 WebM（仅视频轨，不采集麦克风/音频），停止后把字节交给 preload 的
 * `exportAnnotatedVideo` 由主进程转码保存为 MP4。
 *
 * 为什么不再用 `captureStream(0)` + 手动 `requestFrame()`：持续 ONNX 推理会让渲染主线程
 * 阻塞、JS 定时器与 requestFrame 次数不足，WebM 帧时间戳跨度随之缩短（F1-b：2.5s 录制
 * 只得到 0.25s 画面）。自动捕获由浏览器按墙钟采样，主线程繁忙时最多重复帧，不会压缩时长。
 *
 * - 停止后先校验 WebM 时长/数据量：明显截短或空数据不调用导出，给出可重试的错误提示；
 * - 本地视频播放到结尾（含循环播放到结尾附近）自动停止并导出；
 * - 监控停止、切换页面时自动停止并导出，避免后台无感录制；
 * - 仍处于“生成 MP4/保存对话框”阶段时不会重复开始；保存对话框取消重试即可。
 */
export function useAnnotationRecorder(options: AnnotationRecorderOptions): AnnotationRecorderController {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [phase, setPhase] = useState<AnnotationRecorderPhase>('idle');
  const phaseRef = useRef<AnnotationRecorderPhase>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef('video/webm');
  const drawTimerRef = useRef<number | null>(null);
  const elapsedTimerRef = useRef<number | null>(null);
  const startedAtRef = useRef(0);
  const stopReasonRef = useRef<'export' | 'discard' | null>(null);

  const finalizeRef = useRef<() => Promise<void>>(async () => undefined);
  const drawFrameRef = useRef<() => void>(() => undefined);
  const stopRef = useRef<() => void>(() => undefined);
  const startRef = useRef<() => void>(() => undefined);
  /** 等待画面就绪期间阻止重复开始 */
  const startingRef = useRef(false);

  const supported = isAnnotationRecorderSupported();

  const updatePhase = useCallback((next: AnnotationRecorderPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (drawTimerRef.current != null) {
      window.clearInterval(drawTimerRef.current);
      drawTimerRef.current = null;
    }
    if (elapsedTimerRef.current != null) {
      window.clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
  }, []);

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      const { source, data } = optionsRef.current.getFrame();
      if (!source) return;
      drawAnnotationFrame(ctx, source, {
        ...data,
        width: canvas.width,
        height: canvas.height,
        hud: { ...(data.hud ?? {}), timestamp: Date.now() },
      });
    } catch {
      /* 单帧绘制失败不终止录制；下一帧重新尝试 */
    }
  }, []);
  drawFrameRef.current = drawFrame;

  const finalize = useCallback(async () => {
    clearTimers();
    const stopReason = stopReasonRef.current;
    stopReasonRef.current = null;
    recorderRef.current = null;
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* 忽略停止轨道失败 */
        }
      }
    }
    const chunks = chunksRef.current;
    chunksRef.current = [];
    const mime = mimeRef.current;

    if (!mountedRef.current) {
      busyRef.current = false;
      return;
    }
    if (stopReason !== 'export') {
      busyRef.current = false;
      updatePhase('idle');
      setElapsedMs(0);
      return;
    }

    updatePhase('exporting');
    const opts = optionsRef.current;
    try {
      const blob = new Blob(chunks, { type: mime });
      if (!blob || blob.size === 0) {
        opts.notify('error', '未录制到有效画面，请重试。');
        return;
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (bytes.byteLength === 0) {
        opts.notify('error', '未录制到有效画面，请重试。');
        return;
      }
      // 保护：明显截短/空数据的录制不调用导出，避免静默保存错误时长的 MP4。
      // 仅对墙钟 ≥1.5s 的录制做时长探测；1s 级的取消保存/错误反馈流程保持原行为。
      const wallMs = Math.max(0, Date.now() - startedAtRef.current);
      let recordedMs: number | null = null;
      if (wallMs >= RECORDING_MIN_CHECK_WALL_MS) {
        recordedMs = await probeWebmDurationMs(blob);
        if (!mountedRef.current) return;
      }
      const validation = validateRecordingDuration({
        wallMs,
        durationMs: recordedMs,
        bytes: bytes.byteLength,
      });
      if (!validation.ok) {
        opts.notify('error', validation.message ?? '录制时长异常，已取消导出，请重试。');
        return;
      }
      const name = defaultAnnotatedVideoName(opts.cameraName, Date.now());
      const result = await opts.api.exportAnnotatedVideo(bytes, name);
      if (result.saved) {
        const sizeText = formatVideoBytes(Number((result as { bytes?: unknown }).bytes));
        const demoNote = opts.isDemo
          ? '（演示模式：浏览器下载 WebM 原文件，未转码为 MP4）'
          : '';
        opts.notify(
          'success',
          `标注视频已导出${sizeText ? `（${sizeText}）` : ''}${result.path ? ` · ${result.path}` : ''}${demoNote}。`,
        );
      } else if (result.canceled) {
        opts.notify('info', '已取消保存标注视频。');
      } else {
        opts.notify('error', `导出标注视频失败：${result.error || '未知错误'}`);
      }
    } catch (error) {
      opts.notify(
        'error',
        `导出标注视频失败：${error instanceof Error && error.message ? error.message : '请稍后重试'}`,
      );
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        updatePhase('idle');
        setElapsedMs(0);
      }
    }
  }, [clearTimers, updatePhase]);
  finalizeRef.current = finalize;

  const start = useCallback(() => {
    const opts = optionsRef.current;
    if (busyRef.current || startingRef.current || phaseRef.current !== 'idle') return;
    if (!isAnnotationRecorderSupported()) {
      opts.notify('info', '当前环境不支持标注视频录制（需要 MediaRecorder 与 Canvas 捕获能力）。');
      return;
    }
    if (!opts.canRecord) {
      opts.notify('info', '请先启动视频源并确保画面就绪，再导出标注视频。');
      return;
    }
    if (typeof opts.api.exportAnnotatedVideo !== 'function') {
      opts.notify('error', '当前应用版本不支持标注视频导出，请更新后重试。');
      return;
    }
    const first = opts.getFrame();
    if (!first.source) {
      // 本地视频循环/短暂重缓冲时 readyState 可能瞬间低于 2；最多等待 1.5 秒再判定未就绪，
      // 避免用户点击时因一帧的读取空档直接失败。
      startingRef.current = true;
      void (async () => {
        let ready = false;
        try {
          for (let attempt = 0; attempt < 15; attempt += 1) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 100));
            if (phaseRef.current !== 'idle' || busyRef.current) return;
            if (!optionsRef.current.canRecord) break;
            if (optionsRef.current.getFrame().source) {
              ready = true;
              break;
            }
          }
        } finally {
          startingRef.current = false;
        }
        if (ready) startRef.current();
        else optionsRef.current.notify('info', '当前画面尚未就绪，请稍后再试。');
      })();
      return;
    }

    const size = annotationCanvasSize(opts.frameSize);
    let canvas = canvasRef.current;
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvasRef.current = canvas;
    }
    canvas.width = size.width;
    canvas.height = size.height;

    let stream: MediaStream;
    try {
      // 自动捕获：由浏览器媒体时钟按 10fps 采样画布。主线程被持续推理阻塞时，
      // 最多重复上一帧，录制时长仍跟随墙钟（不再依赖 JS 定时器/requestFrame 次数）。
      stream = canvas.captureStream(ANNOTATION_CAPTURE_FPS);
      if (stream.getVideoTracks().length === 0) {
        for (const track of stream.getTracks()) track.stop();
        throw new Error('画布未产生视频轨');
      }
    } catch (error) {
      opts.notify(
        'error',
        `无法开始录制：${error instanceof Error && error.message ? error.message : '画布捕获失败'}`,
      );
      return;
    }

    const mime = pickWebmMimeType((candidate) => MediaRecorder.isTypeSupported(candidate));
    if (!mime) {
      for (const track of stream.getTracks()) track.stop();
      opts.notify('error', '当前环境不支持 WebM 视频录制，无法导出标注视频。');
      return;
    }

    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, {
        mimeType: mime,
        videoBitsPerSecond: 4_000_000,
      });
    } catch (error) {
      for (const track of stream.getTracks()) track.stop();
      opts.notify(
        'error',
        `无法开始录制：${error instanceof Error && error.message ? error.message : 'MediaRecorder 初始化失败'}`,
      );
      return;
    }

    mimeRef.current = mime;
    chunksRef.current = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onerror = () => {
      optionsRef.current.notify('error', '标记录制过程中出现错误，已停止录制。');
      stopReasonRef.current = 'discard';
      clearTimers();
      const active = recorderRef.current;
      try {
        if (active && active.state !== 'inactive') active.stop();
        else void finalizeRef.current();
      } catch {
        void finalizeRef.current();
      }
    };
    recorder.onstop = () => {
      void finalizeRef.current();
    };

    recorderRef.current = recorder;
    streamRef.current = stream;
    stopReasonRef.current = null;
    busyRef.current = true;
    startedAtRef.current = Date.now();

    // 先画一帧再开始录制，避免开头出现空白画面
    drawFrameRef.current();
    try {
      recorder.start(250);
    } catch (error) {
      busyRef.current = false;
      recorderRef.current = null;
      streamRef.current = null;
      for (const track of stream.getTracks()) track.stop();
      opts.notify(
        'error',
        `无法开始录制：${error instanceof Error && error.message ? error.message : 'MediaRecorder 启动失败'}`,
      );
      return;
    }

    updatePhase('recording');
    setElapsedMs(0);
    drawTimerRef.current = window.setInterval(() => drawFrameRef.current(), 100);
    elapsedTimerRef.current = window.setInterval(() => {
      if (mountedRef.current) setElapsedMs(Date.now() - startedAtRef.current);
    }, 250);
  }, [updatePhase]);
  startRef.current = start;

  const stopAndExport = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || phaseRef.current !== 'recording') return;
    stopReasonRef.current = 'export';
    clearTimers();
    updatePhase('exporting');
    try {
      if (recorder.state !== 'inactive') recorder.stop();
      else void finalizeRef.current();
    } catch {
      stopReasonRef.current = 'discard';
      void finalizeRef.current();
    }
  }, [clearTimers, updatePhase]);
  stopRef.current = stopAndExport;

  const cancel = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || phaseRef.current !== 'recording') return;
    stopReasonRef.current = 'discard';
    clearTimers();
    updatePhase('exporting');
    try {
      if (recorder.state !== 'inactive') recorder.stop();
      else void finalizeRef.current();
    } catch {
      void finalizeRef.current();
    }
  }, [clearTimers, updatePhase]);

  /* 本地视频播放结束（含循环播放临近结尾）自动停止并导出 */
  const { sourceMode, videoRef } = options;
  useEffect(() => {
    if (phase !== 'recording' || sourceMode !== 'file') return undefined;
    const video = videoRef.current;
    if (!video) return undefined;
    const maybeStop = () => {
      if (phaseRef.current !== 'recording') return;
      if (isLocalVideoAtEnd(video, Date.now() - startedAtRef.current, 1500)) {
        stopRef.current();
      }
    };
    video.addEventListener('ended', maybeStop);
    video.addEventListener('timeupdate', maybeStop);
    const timer = window.setInterval(maybeStop, 400);
    return () => {
      video.removeEventListener('ended', maybeStop);
      video.removeEventListener('timeupdate', maybeStop);
      window.clearInterval(timer);
    };
  }, [phase, sourceMode, videoRef]);

  /* 监控停止 / 离开实时画面：自动停止并导出，避免后台无感录制 */
  useEffect(() => {
    if (phase === 'recording' && (!options.running || !options.active)) {
      stopRef.current();
    }
  }, [phase, options.running, options.active]);

  /* 组件卸载：停止定时器与轨道；正在导出的请求由主进程继续处理 */
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimers();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        stopReasonRef.current = 'discard';
        try {
          recorder.stop();
        } catch {
          /* 忽略卸载时的停止失败 */
        }
      }
      recorderRef.current = null;
      const stream = streamRef.current;
      streamRef.current = null;
      if (stream) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            /* 忽略 */
          }
        }
      }
      busyRef.current = false;
    };
  }, [clearTimers]);

  return {
    supported,
    phase,
    recording: phase === 'recording',
    busy: phase !== 'idle',
    elapsedMs,
    elapsedLabel: formatRecordingClock(elapsedMs),
    start,
    stopAndExport,
    cancel,
  };
}
