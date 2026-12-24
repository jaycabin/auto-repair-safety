/**
 * 标注视频录制的纯函数工具（不依赖 DOM），供 useAnnotationRecorder 与单元测试使用。
 * 录制只使用 Canvas.captureStream + MediaRecorder（视频轨），不采集麦克风/音频。
 */

/**
 * 主进程只接受 WebM（EBML 魔数 1A45DFA3）；按优先级尝试编码器。
 * VP8 优先：浏览器侧只做中间录制（主进程会重新编码为 H.264 MP4），VP8 硬件/软件
 * 编码开销远低于 VP9；在同时运行 ONNX 推理的低配机器上能显著减少掉帧。
 */
export const WEBM_MIME_CANDIDATES = [
  'video/webm;codecs=vp8',
  'video/webm;codecs=vp9',
  'video/webm',
] as const;

/**
 * 录制捕获帧率：录制画布用 `captureStream(10)` 自动捕获，由浏览器媒体时钟驱动帧时间戳；
 * 即使渲染主线程被持续推理/UI 阻塞、绘制间隔被拉长，录制时长仍跟随墙钟，不会因手动
 * `requestFrame` 次数不足而被压缩（T5 F1-b 根因）。绘制仍按 100ms 间隔进行，保持 10fps 内容。
 */
export const ANNOTATION_CAPTURE_FPS = 10;

/** 录制时长一致性校验：仅对墙钟 ≥1.5s 的录制生效，避免影响 1s 级取消/失败流程 */
export const RECORDING_MIN_CHECK_WALL_MS = 1500;
/** WebM 时长至少应为墙钟的 60%（允许浏览器首帧/编码取整造成的偏差） */
export const RECORDING_MIN_DURATION_RATIO = 0.6;
/** 录制时长绝对下限（毫秒）；短于该值的 ≥1.5s 录制视为明显截短 */
export const RECORDING_MIN_DURATION_MS = 1000;
/** 无法解析 WebM 时长时，低于该字节数视为没有有效画面 */
export const RECORDING_TINY_BYTES = 2048;

export type RecordingValidationIssue = 'empty' | 'short';

export interface RecordingValidationResult {
  /** 是否实际执行了时长校验（墙钟过短时跳过） */
  checked: boolean;
  ok: boolean;
  issue: RecordingValidationIssue | null;
  /** 面向用户的错误提示；ok=true 时为 null */
  message: string | null;
}

/**
 * 纯函数：在导出前识别明显的录制时长异常/空数据，避免把截短的 WebM 静默交给主进程保存。
 * - bytes ≤ 0：空数据（无论时长）；
 * - 墙钟 <1.5s：不做时长判定（取消保存/1s 短录制仍按原流程走）；
 * - 可解析时长：要求时长 ≥ max(1000ms, 墙钟×60%)，给 100ms 取整余量；
 * - 无法解析时长：仅拦截极小文件（<2KB），其余放行并依赖自动捕获的可靠性。
 */
export function validateRecordingDuration(input: {
  wallMs: number;
  durationMs: number | null;
  bytes: number;
}): RecordingValidationResult {
  const bytes = Number.isFinite(input.bytes) ? input.bytes : 0;
  if (bytes <= 0) {
    return {
      checked: false,
      ok: false,
      issue: 'empty',
      message: '未录制到有效画面，请重试。',
    };
  }
  const wallMs = Number.isFinite(input.wallMs) && input.wallMs > 0 ? input.wallMs : 0;
  if (wallMs < RECORDING_MIN_CHECK_WALL_MS) {
    return { checked: false, ok: true, issue: null, message: null };
  }
  const duration =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs > 0
      ? input.durationMs
      : null;
  if (duration == null) {
    if (bytes < RECORDING_TINY_BYTES) {
      return {
        checked: true,
        ok: false,
        issue: 'empty',
        message: '未录制到有效画面，请重试。',
      };
    }
    return { checked: true, ok: true, issue: null, message: null };
  }
  const expectedMin = Math.max(RECORDING_MIN_DURATION_MS, wallMs * RECORDING_MIN_DURATION_RATIO);
  if (duration + 100 < expectedMin) {
    const wallSeconds = (wallMs / 1000).toFixed(1);
    const durationSeconds = (duration / 1000).toFixed(1);
    return {
      checked: true,
      ok: false,
      issue: 'short',
      message: `录制时长异常（已录制 ${wallSeconds} 秒，画面约 ${durationSeconds} 秒），已取消导出，请重试。`,
    };
  }
  return { checked: true, ok: true, issue: null, message: null };
}

/**
 * 在渲染进程读取 MediaRecorder 产出的 WebM 时长（毫秒）。
 *
 * Chromium 的 MediaRecorder WebM 通常不写 Duration 元数据：video.loadedmetadata 后
 * `duration` 为 Infinity；把它跳到极大时间点会触发浏览器回填真实时长并派发 durationchange。
 * 仅使用本地 blob URL 与隐藏 video 元素；不播放、不采集音频/网络；超时或无法解析返回 null。
 */
export async function probeWebmDurationMs(blob: Blob, timeoutMs = 1500): Promise<number | null> {
  if (
    typeof document === 'undefined' ||
    typeof window === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return null;
  }
  if (!blob || blob.size <= 0) return null;
  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 1500;
  return new Promise<number | null>((resolve) => {
    let url = '';
    let settled = false;
    let timer = 0;
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    const finish = (value: number | null): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onMetadata);
      video.removeEventListener('durationchange', maybeFinish);
      video.removeEventListener('error', onError);
      try {
        video.pause();
      } catch {
        /* ignore */
      }
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        /* ignore */
      }
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* ignore */
        }
      }
      resolve(value);
    };

    const readDuration = (): number | null => {
      const d = video.duration;
      return typeof d === 'number' && Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : null;
    };
    const onError = (): void => finish(null);
    const maybeFinish = (): void => {
      const d = readDuration();
      if (d != null) finish(d);
    };
    const onMetadata = (): void => {
      const d = readDuration();
      if (d != null) {
        finish(d);
        return;
      }
      try {
        // Chrome 常用技巧：跳转到极远处，迫使 duration 由 Infinity 变为真实值
        video.currentTime = 1e101;
      } catch {
        finish(null);
      }
    };

    timer = window.setTimeout(() => finish(readDuration()), safeTimeout);
    try {
      url = URL.createObjectURL(blob);
      video.addEventListener('loadedmetadata', onMetadata);
      video.addEventListener('durationchange', maybeFinish);
      video.addEventListener('error', onError);
      video.src = url;
      video.load();
    } catch {
      finish(null);
    }
  });
}

/** 运行环境是否具备 Canvas 录制能力（Electron/Chromium 均支持） */
export function isAnnotationRecorderSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    typeof Blob !== 'undefined' &&
    typeof Blob.prototype.arrayBuffer === 'function'
  );
}

/** 选择当前环境支持的第一个 WebM MIME；都不支持时返回 null（拒绝录制） */
export function pickWebmMimeType(isSupported: (mime: string) => boolean): string | null {
  if (typeof isSupported !== 'function') return null;
  for (const mime of WEBM_MIME_CANDIDATES) {
    try {
      if (isSupported(mime)) return mime;
    } catch {
      /* 某些环境的 isTypeSupported 可能抛错；继续尝试下一个 */
    }
  }
  return null;
}

/**
 * 录制画布尺寸：沿用原始画面宽高比，宽度上限 640，宽高取偶数
 * （H.264 4:2:0 要求偶数尺寸；主进程转码前也会再取偶数）。
 *
 * 为什么上限是 640：这是 v1.2 录制画布约定（QA 验收契约），同时为“持续 ONNX 推理 +
 * 浏览器 MediaRecorder 编码 + 主进程 FFmpeg 转码”并行留出余量；640×360@10fps 在本机
 * 持续推理压力下可稳定逐帧录制。画布仍按原始宽高比缩放，标注坐标保持正确。
 */
export function annotationCanvasSize(
  frameSize: { width: number; height: number },
  maxWidth = 640,
): { width: number; height: number } {
  const rawW = Number.isFinite(frameSize?.width) && frameSize.width >= 2 ? frameSize.width : 1280;
  const rawH = Number.isFinite(frameSize?.height) && frameSize.height >= 2 ? frameSize.height : 720;
  const limit = Number.isFinite(maxWidth) && maxWidth >= 64 ? Math.min(640, maxWidth) : 640;
  const scale = Math.min(1, limit / rawW);
  const even = (value: number): number => {
    const rounded = Math.max(2, Math.round(value));
    return rounded % 2 === 0 ? rounded : rounded - 1;
  };
  return { width: even(rawW * scale), height: even(rawH * scale) };
}

/** 录制时长 mm:ss（超过 1 小时仍以分钟累计，避免布局跳动） */
export function formatRecordingClock(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** 默认文件名（主进程会再次清理并强制 .mp4；此处只提供可读建议名） */
export function defaultAnnotatedVideoName(cameraName: string, now: number = Date.now()): string {
  const date = new Date(now);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const name = (cameraName || '工位').trim().slice(0, 24) || '工位';
  return `安修卫士-标注视频-${name}-${stamp}.mp4`;
}

/**
 * 本地视频循环播放时不会触发 ended，因此在播放到结尾附近时也视为结束。
 * 要求录制已持续至少 minElapsedMs，避免在视频结尾刚开始录制时立刻停止。
 */
export function isLocalVideoAtEnd(
  video: { duration: number; currentTime: number; ended?: boolean },
  elapsedMs: number,
  minElapsedMs = 1500,
): boolean {
  if (!Number.isFinite(elapsedMs) || elapsedMs < minElapsedMs) return false;
  if (video.ended === true) return true;
  if (!Number.isFinite(video.duration) || video.duration <= 0) return false;
  if (!Number.isFinite(video.currentTime) || video.currentTime <= 0) return false;
  return video.currentTime >= video.duration - 0.3;
}

/** 录制文件体积提示（用于导出成功反馈） */
export function formatVideoBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
