/**
 * 安修卫士 — 事件前后短视频录制（#6）
 *
 * 按 camera 维护事件前的 JPEG 环形缓冲；事件触发后收集 [triggeredAt-preMs, triggeredAt+postMs]
 * 的帧，用 ffmpeg-static 编码为 WebM 写入 clipsDir，并通过 onClipReady / onError 通知主进程。
 *
 * 设计要点：
 * - 主进程每帧 detect 后调用 `pushFrame(cameraId, jpeg, timestamp)`（timestamp 与事件 triggeredAt
 *   使用同一时钟，建议都取 DetectRequest.timestamp / analyzer 的 now）；
 * - 保存新事件后调用 `onEvents(cameraId, events)`；此时当前帧应已 pushFrame；
 * - 收尾触发：后续帧时间戳达到 triggeredAt+postMs 时立即收尾；若无后续帧，则由定时器在
 *   postMs 之后约 0.5s 兜底收尾（预留编码/送达延迟，帧选择仍严格按时间戳窗口）；
 * - 多个事件同一帧：每个事件各自生成一个片段文件（按 event.id 命名，简单可靠）；
 * - 并发：同时最多 maxConcurrent 个 ffmpeg 进程，其余排队；无事件不写盘；
 * - reset(cameraId?)：用当前缓冲立即收尾该 camera 的待处理事件并清空缓冲（切源/停止时调用）；
 * - dispose()：清空定时器/队列、终止编码进程、清理临时文件；之后不再回调。
 *
 * 输出：`<clipsDir>/<sanitized eventId>.webm`；先写 `.part` 临时文件，成功后 rename，失败清理。
 * 编码参数：image2pipe → libvpx-vp9（crf 36、realtime、cpu-used 5、row-mt）→ WebM；输入帧率按
 * 帧时间戳推算（1–15fps），无时间戳信息时回退 fallbackFps（默认 3）。
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import type { EventRecord } from '../shared/types';

export const CLIP_RECORDER_DEFAULTS = {
  /** 事件前保留时长（毫秒）。 */
  preMs: 3000,
  /** 事件后继续收集时长（毫秒）。 */
  postMs: 3000,
  /** 每个 camera 环形缓冲最多保留帧数（内存上限）。 */
  maxFramesPerCamera: 160,
  /** 同时运行的 ffmpeg 编码进程上限。 */
  maxConcurrent: 2,
  /** 单次编码超时（毫秒）。 */
  encodeTimeoutMs: 60_000,
  /** 帧时间戳不可用时的回退帧率。 */
  fallbackFps: 3,
} as const;

/** post 窗口结束后等待“最后一帧送达/编码”的定时器宽限（毫秒）。 */
const CLIP_TIMER_GRACE_MS = 500;
const CLIP_VIDEO_CRF = 36;

export interface ClipRecorderOptions {
  /** 片段输出目录（不存在会自动创建）。 */
  clipsDir: string;
  /** ffmpeg 可执行文件；缺省用 ffmpeg-static；传 null 表示禁用（编码时走 onError）。 */
  ffmpegPath?: string | null;
  preMs?: number;
  postMs?: number;
  maxFramesPerCamera?: number;
  maxConcurrent?: number;
  encodeTimeoutMs?: number;
  fallbackFps?: number;
  onClipReady?: (info: ClipReadyInfo) => void;
  onError?: (info: ClipErrorInfo) => void;
}

/** onEvents 需要的事件字段（EventRecord 可直接传入）。 */
export type ClipEventRef = Pick<EventRecord, 'id' | 'triggeredAt'>;

export interface ClipReadyInfo {
  eventId: string;
  cameraId: string;
  /** clipsDir 下的文件名（例如 evt-xxx.webm）。 */
  clipFile: string;
  /** 绝对路径。 */
  path: string;
  /** 事件触发时间（与帧时间戳同一时钟）。 */
  triggeredAt: number;
  /** 估算片段时长（毫秒，按帧数与推算帧率）。 */
  durationMs: number;
  frameCount: number;
  sizeBytes: number;
}

export interface ClipErrorInfo {
  eventId: string;
  cameraId: string;
  error: string;
}

interface ResolvedClipOptions {
  preMs: number;
  postMs: number;
  maxFramesPerCamera: number;
  maxConcurrent: number;
  encodeTimeoutMs: number;
  fallbackFps: number;
}

interface FrameEntry {
  jpeg: Buffer;
  timestamp: number;
}

interface PendingClip {
  eventId: string;
  triggeredAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface CameraState {
  frames: FrameEntry[];
  pending: Map<string, PendingClip>;
}

interface ClipJob {
  cameraId: string;
  eventId: string;
  triggeredAt: number;
  frames: FrameEntry[];
}

/**
 * 事件 id → 片段文件名（清理路径/非法字符，固定 .webm 后缀）。
 * 与 store.ts 的 eventFileStem 规则保持一致（同样截断到 80 字符），
 * 使 clipsDir 下的文件名与 EventRecord.clipFile 一致，避免产生同名/孤儿文件。
 */
export function clipFileNameForEvent(eventId: string): string {
  const safe = String(eventId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return `${safe || 'event'}.webm`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cameraKeyOf(cameraId: unknown): string {
  return typeof cameraId === 'string' && cameraId ? cameraId : 'default';
}

function nonNegativeInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : fallback;
}

function positiveInt(value: number | undefined, fallback: number): number {
  const n = nonNegativeInt(value, fallback);
  return n >= 1 ? n : 1;
}

function computeClipFps(frames: readonly FrameEntry[], fallbackFps: number): number {
  const fallback = Math.min(30, Math.max(1, fallbackFps));
  if (frames.length < 2) return fallback;
  const spanMs = frames[frames.length - 1].timestamp - frames[0].timestamp;
  if (!(spanMs > 0)) return fallback;
  const fps = (frames.length - 1) / (spanMs / 1000);
  return Math.round(Math.min(15, Math.max(1, fps)) * 100) / 100;
}

/**
 * 事件前后短视频录制器。
 * 主进程单线程按序调用 pushFrame/onEvents/reset/dispose 即可；编码异步进行。
 */
export class ClipRecorder {
  readonly clipsDir: string;

  private readonly ffmpegPath: string | null;
  private readonly options: ResolvedClipOptions;
  private readonly onClipReady?: (info: ClipReadyInfo) => void;
  private readonly onError?: (info: ClipErrorInfo) => void;
  private readonly cameras = new Map<string, CameraState>();
  private readonly queue: ClipJob[] = [];
  private readonly activeChildren = new Set<ReturnType<typeof spawn>>();
  private active = 0;
  private disposed = false;

  constructor(options: ClipRecorderOptions) {
    if (!options || typeof options.clipsDir !== 'string' || options.clipsDir.trim() === '') {
      throw new Error('ClipRecorder: clipsDir 不能为空');
    }
    this.clipsDir = resolve(options.clipsDir);
    this.ffmpegPath =
      options.ffmpegPath === undefined ? (ffmpegStatic as string | null) : options.ffmpegPath;
    this.onClipReady = options.onClipReady;
    this.onError = options.onError;
    this.options = {
      preMs: nonNegativeInt(options.preMs, CLIP_RECORDER_DEFAULTS.preMs),
      postMs: nonNegativeInt(options.postMs, CLIP_RECORDER_DEFAULTS.postMs),
      maxFramesPerCamera: positiveInt(
        options.maxFramesPerCamera,
        CLIP_RECORDER_DEFAULTS.maxFramesPerCamera,
      ),
      maxConcurrent: positiveInt(options.maxConcurrent, CLIP_RECORDER_DEFAULTS.maxConcurrent),
      encodeTimeoutMs: Math.max(
        1000,
        nonNegativeInt(options.encodeTimeoutMs, CLIP_RECORDER_DEFAULTS.encodeTimeoutMs),
      ),
      fallbackFps: Math.min(
        30,
        Math.max(
          1,
          typeof options.fallbackFps === 'number' && Number.isFinite(options.fallbackFps)
            ? options.fallbackFps
            : CLIP_RECORDER_DEFAULTS.fallbackFps,
        ),
      ),
    };
    mkdirSync(this.clipsDir, { recursive: true });
  }

  /** 待处理片段数：等待 post 窗口 + 排队 + 编码中。 */
  get pendingCount(): number {
    let count = this.queue.length + this.active;
    for (const camera of this.cameras.values()) count += camera.pending.size;
    return count;
  }

  /**
   * 追加一帧（JPEG 字节）。timestamp 缺省 Date.now()；应与事件 triggeredAt 同源。
   * 帧为空/非 Uint8Array 时忽略；dispose 后忽略。
   */
  pushFrame(cameraId: string, jpeg: Uint8Array, timestamp?: number): void {
    if (this.disposed) return;
    if (!(jpeg instanceof Uint8Array) || jpeg.byteLength === 0) return;
    const key = cameraKeyOf(cameraId);
    const ts = typeof timestamp === 'number' && Number.isFinite(timestamp) ? timestamp : Date.now();
    let camera = this.cameras.get(key);
    if (!camera) {
      camera = { frames: [], pending: new Map() };
      this.cameras.set(key, camera);
    }
    camera.frames.push({
      jpeg: Buffer.isBuffer(jpeg) ? jpeg : Buffer.from(jpeg),
      timestamp: ts,
    });

    // 兜底：即使定时器被事件循环延迟，只要新帧时间戳已越过 post 窗口就立即收尾
    //（先收尾再裁剪，保证窗口内帧仍在缓冲中）。
    for (const pending of Array.from(camera.pending.values())) {
      if (ts >= pending.triggeredAt + this.options.postMs) {
        this.finalizePending(key, pending.eventId);
      }
    }

    // 裁剪：保留最近 pre+post 窗口；有 pending 时额外保留其 pre 起点之后的帧。
    let keepFrom = ts - (this.options.preMs + this.options.postMs);
    for (const pending of camera.pending.values()) {
      keepFrom = Math.min(keepFrom, pending.triggeredAt - this.options.preMs);
    }
    let drop = 0;
    while (drop < camera.frames.length && camera.frames[drop].timestamp < keepFrom) drop += 1;
    if (drop > 0) camera.frames.splice(0, drop);
    if (camera.frames.length > this.options.maxFramesPerCamera) {
      camera.frames.splice(0, camera.frames.length - this.options.maxFramesPerCamera);
    }
  }

  /**
   * 登记一组新事件，开始收集前后帧。应在当前帧已 pushFrame 之后调用。
   * 同一 eventId 在收尾前重复登记会被忽略；空事件/非法 id 忽略。
   */
  onEvents(cameraId: string, events: readonly ClipEventRef[]): void {
    if (this.disposed || !Array.isArray(events) || events.length === 0) return;
    const key = cameraKeyOf(cameraId);
    let camera = this.cameras.get(key);
    if (!camera) {
      camera = { frames: [], pending: new Map() };
      this.cameras.set(key, camera);
    }
    const lastFrameTs = camera.frames.length
      ? camera.frames[camera.frames.length - 1].timestamp
      : Date.now();
    for (const event of events) {
      if (!event || typeof event.id !== 'string' || !event.id) continue;
      if (camera.pending.has(event.id)) continue;
      const triggeredAt =
        typeof event.triggeredAt === 'number' && Number.isFinite(event.triggeredAt)
          ? event.triggeredAt
          : lastFrameTs;
      camera.pending.set(event.id, { eventId: event.id, triggeredAt });
      const remaining = Math.max(0, triggeredAt + this.options.postMs - Date.now());
      const timer = setTimeout(
        () => this.finalizePending(key, event.id),
        remaining + CLIP_TIMER_GRACE_MS,
      );
      const pending = camera.pending.get(event.id);
      if (pending) pending.timer = timer;
    }
  }

  /**
   * 立即收尾指定 camera（不传则全部 camera）的待处理事件并清空其缓冲。
   * 已登记事件的片段仍会编码；之后的新帧从空缓冲重新开始（避免跨场景混帧）。
   */
  reset(cameraId?: string): void {
    if (this.disposed) return;
    const keys = cameraId === undefined ? Array.from(this.cameras.keys()) : [cameraKeyOf(cameraId)];
    for (const key of keys) {
      const camera = this.cameras.get(key);
      if (!camera) continue;
      for (const eventId of Array.from(camera.pending.keys())) {
        this.finalizePending(key, eventId);
      }
      this.cameras.delete(key);
    }
  }

  /** 停止录制：清空定时器/队列、终止编码进程、清理临时文件；之后不再回调。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const camera of this.cameras.values()) {
      for (const pending of camera.pending.values()) {
        if (pending.timer) clearTimeout(pending.timer);
      }
      camera.pending.clear();
      camera.frames = [];
    }
    this.cameras.clear();
    this.queue.length = 0;
    for (const child of Array.from(this.activeChildren)) {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
    this.activeChildren.clear();
  }

  /* ----------------------------- 内部 ----------------------------- */

  private finalizePending(cameraId: string, eventId: string): void {
    const camera = this.cameras.get(cameraId);
    if (!camera) return;
    const pending = camera.pending.get(eventId);
    if (!pending) return;
    camera.pending.delete(eventId);
    if (pending.timer) clearTimeout(pending.timer);
    if (this.disposed) return;

    const windowStart = pending.triggeredAt - this.options.preMs;
    const windowEnd = pending.triggeredAt + this.options.postMs;
    const frames = camera.frames
      .filter((frame) => frame.timestamp >= windowStart && frame.timestamp <= windowEnd)
      .sort((a, b) => a.timestamp - b.timestamp);
    if (frames.length === 0) {
      this.emitError({
        eventId,
        cameraId,
        error: '没有可用的视频帧，无法生成事件片段',
      });
      return;
    }
    this.queue.push({ cameraId, eventId, triggeredAt: pending.triggeredAt, frames });
    this.pump();
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.active < this.options.maxConcurrent && this.queue.length > 0) {
      const job = this.queue.shift();
      if (!job) break;
      this.active += 1;
      void this.runJob(job).finally(() => {
        this.active -= 1;
        this.pump();
      });
    }
  }

  private async runJob(job: ClipJob): Promise<void> {
    try {
      await this.encodeJob(job);
    } catch (error) {
      this.emitError({ eventId: job.eventId, cameraId: job.cameraId, error: errorMessage(error) });
    }
  }

  private async encodeJob(job: ClipJob): Promise<void> {
    if (this.disposed) return;
    const ffmpeg = this.ffmpegPath;
    if (!ffmpeg) throw new Error('未找到内置 FFmpeg，无法生成短视频片段');
    const fps = computeClipFps(job.frames, this.options.fallbackFps);
    const durationMs = Math.round((job.frames.length / fps) * 1000);
    const clipFile = clipFileNameForEvent(job.eventId);
    const finalPath = join(this.clipsDir, clipFile);
    const tempPath = join(this.clipsDir, `.${clipFile}.${randomUUID().slice(0, 8)}.part`);
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'image2pipe',
      '-framerate',
      String(fps),
      '-i',
      'pipe:0',
      '-vf',
      'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v',
      'libvpx-vp9',
      '-b:v',
      '0',
      '-crf',
      String(CLIP_VIDEO_CRF),
      '-deadline',
      'realtime',
      '-cpu-used',
      '5',
      '-row-mt',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-an',
      '-f',
      'webm',
      '-y',
      tempPath,
    ];

    let stderr = '';
    const input = Buffer.concat(job.frames.map((frame) => frame.jpeg));
    const child = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    this.activeChildren.add(child);

    try {
      await new Promise<void>((resolvePromise, rejectPromise) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let spawnError: Error | null = null;
        const finish = (error?: Error): void => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          this.activeChildren.delete(child);
          if (error) rejectPromise(error);
          else resolvePromise();
        };

        child.on('error', (error) => {
          spawnError = error;
          finish(new Error(`FFmpeg 启动失败：${error.message}`));
        });
        child.on('close', (code, signal) => {
          if (spawnError) {
            finish(new Error(`FFmpeg 启动失败：${spawnError.message}`));
            return;
          }
          if (code !== 0) {
            const tail = stderr
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean)
              .slice(-2)
              .join('；');
            finish(
              new Error(
                `FFmpeg 编码失败（退出码 ${code ?? signal ?? '未知'}）${tail ? `：${tail}` : ''}`,
              ),
            );
            return;
          }
          finish();
        });
        timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            /* ignore */
          }
          finish(new Error(`短视频编码超时（${this.options.encodeTimeoutMs}ms）`));
        }, this.options.encodeTimeoutMs);

        child.stderr?.on('data', (chunk: Buffer) => {
          stderr = (stderr + chunk.toString('utf8')).slice(-2000);
        });
        // ffmpeg 提前退出时写入会触发 EPIPE；由 close/error 统一收尾。
        child.stdin?.on('error', () => undefined);
        try {
          child.stdin?.end(input);
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        }
      });

      if (!existsSync(tempPath)) throw new Error('FFmpeg 未生成输出文件');
      const sizeBytes = statSync(tempPath).size;
      if (sizeBytes <= 0) throw new Error('FFmpeg 输出文件为空');
      if (!this.disposed) {
        try {
          if (existsSync(finalPath)) rmSync(finalPath, { force: true });
        } catch {
          /* ignore */
        }
        renameSync(tempPath, finalPath);
        this.emitReady({
          eventId: job.eventId,
          cameraId: job.cameraId,
          clipFile,
          path: finalPath,
          triggeredAt: job.triggeredAt,
          durationMs,
          frameCount: job.frames.length,
          sizeBytes,
        });
      } else {
        try {
          rmSync(tempPath, { force: true });
        } catch {
          /* ignore */
        }
      }
    } catch (error) {
      this.activeChildren.delete(child);
      try {
        rmSync(tempPath, { force: true });
      } catch {
        /* ignore */
      }
      throw error;
    }
  }

  private emitReady(info: ClipReadyInfo): void {
    if (this.disposed) return;
    try {
      this.onClipReady?.(info);
    } catch (error) {
      console.error('[clip] onClipReady 回调异常:', error);
    }
  }

  private emitError(info: ClipErrorInfo): void {
    if (this.disposed) return;
    try {
      this.onError?.(info);
    } catch (error) {
      console.error('[clip] onError 回调异常:', error);
    }
  }
}
