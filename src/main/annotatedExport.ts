/**
 * 安修卫士 — 标注视频导出（v1.2）
 *
 * 渲染层用 MediaRecorder 录制带标注的 WebM（ArrayBuffer / Uint8Array），主进程校验后：
 * 1. 用 Electron 保存对话框让用户选择保存路径（渲染层只能提供“默认文件名”建议，
 *    不能指定目标路径，避免任意未校验写入）；
 * 2. 用仓库内置 ffmpeg-static 把 WebM 转成 H.264 / yuv420p / faststart 的 MP4；
 * 3. 先写入目标目录下的临时文件，成功后才 rename 成目标文件；失败、超时、取消均清理
 *    临时文件，不留下半成品；支持超时（子进程超时终止）与取消（AbortSignal）。
 *
 * 本模块不依赖 Electron，便于单元测试；IPC 与保存对话框接线在 main.ts。
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, readSync, renameSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import type { ExportResult } from '../shared/types';

export const ANNOTATED_VIDEO_EXTENSION = '.mp4';
export const ANNOTATED_VIDEO_FALLBACK_STEM = '标注视频';

export const ANNOTATED_EXPORT_DEFAULTS = {
  /** 单次导出允许的录制数据上限（字节）；防止 IPC 传入超大缓冲区耗尽内存。 */
  maxInputBytes: 512 * 1024 * 1024,
  /** 单次转码超时（毫秒）。 */
  timeoutMs: 10 * 60 * 1000,
  /** libx264 速度档位：veryfast 在体积与耗时之间较均衡。 */
  preset: 'veryfast',
  /** libx264 恒定质量；数值越小画质越高、文件越大。 */
  crf: 23,
} as const;

/** WebM/Matroska 的 EBML 魔数。 */
const WEBM_MAGIC = [0x1a, 0x45, 0xdf, 0xa3] as const;
const MAX_STEM_LENGTH = 80;
const VIDEO_EXTENSION_RE = /\.(webm|mp4|m4v|mkv|mov|avi)$/i;
const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const X264_PRESETS = new Set([
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
  'slow',
  'slower',
  'veryslow',
  'placebo',
]);
/** 超时/取消后等待 FFmpeg 退出的宽限；超过后不再等待（仍会尽力清理临时文件）。 */
const KILL_WAIT_MS = 5000;
const TEMP_FILE_PREFIX = '.annotated-';

export type AnnotatedExportErrorCode = 'invalid-input' | 'canceled' | 'timeout' | 'ffmpeg' | 'io';

/** 导出流程中的可分类错误；canceled 会被 saveAnnotatedVideo 映射为 { saved:false, canceled:true }。 */
export class AnnotatedExportError extends Error {
  readonly code: AnnotatedExportErrorCode;

  constructor(code: AnnotatedExportErrorCode, message: string) {
    super(message);
    this.name = 'AnnotatedExportError';
    this.code = code;
  }
}

export interface AnnotatedVideoValidationOptions {
  /** 允许的最大输入字节数；缺省 ANNOTATED_EXPORT_DEFAULTS.maxInputBytes。 */
  maxBytes?: number;
}

export interface AnnotatedTranscodeOptions {
  /** ffmpeg 可执行文件；缺省使用 ffmpeg-static；传 null 表示不可用。 */
  ffmpegPath?: string | null;
  /** 转码超时（毫秒）；缺省 10 分钟。 */
  timeoutMs?: number;
  /** 取消信号：中止时终止 FFmpeg、清理临时文件并返回 canceled。 */
  signal?: AbortSignal;
  /** libx264 preset（白名单）。 */
  preset?: string;
  /** libx264 CRF（0..51）。 */
  crf?: number;
  /** 仅测试/诊断：FFmpeg 子进程启动后回调（此时临时文件路径已确定）。 */
  onSpawn?: (info: { tempPath: string; pid?: number }) => void;
}

export interface AnnotatedTranscodeResult {
  path: string;
  bytes: number;
  elapsedMs: number;
}

export interface AnnotatedVideoExportContext extends AnnotatedTranscodeOptions {
  /** 弹出保存对话框并把用户选择的路径交回；返回 null 表示用户取消。 */
  choosePath: (suggestedName: string) => Promise<string | null>;
  /** 默认文件名为空/非法时使用的名称主干（不含扩展名）。 */
  fallbackStem?: string;
  maxInputBytes?: number;
}

export type AnnotatedVideoExportResult = ExportResult & {
  /** 成功后输出 MP4 的字节数。 */
  bytes?: number;
};

/* ------------------------------------------------------------------ */
/* 输入校验 / 文件名 / 扩展名                                           */
/* ------------------------------------------------------------------ */

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatByteLimit(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${bytes} 字节`;
}

function resolveMaxBytes(value: number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value);
  return ANNOTATED_EXPORT_DEFAULTS.maxInputBytes;
}

function resolveTimeoutMs(value: number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.max(1, Math.round(value));
  return ANNOTATED_EXPORT_DEFAULTS.timeoutMs;
}

export function isWebmBuffer(input: Uint8Array): boolean {
  if (!(input instanceof Uint8Array) || input.byteLength < WEBM_MAGIC.length) return false;
  return WEBM_MAGIC.every((byte, index) => input[index] === byte);
}

/**
 * 校验渲染层通过 IPC 传来的视频数据：
 * - 仅接受 ArrayBuffer 或 Uint8Array（含 Node Buffer；Electron 结构化克隆后二者之一）；
 * - 必须非空、不超过上限，并带 WebM/EBML 魔数（渲染层录制的是 WebM）。
 * 返回共享底层内存的 Buffer 视图（不复制大视频），调用方不得在异步等待后修改原始数据。
 */
export function normalizeAnnotatedVideoBuffer(
  input: unknown,
  options: AnnotatedVideoValidationOptions = {},
): Buffer {
  const maxBytes = resolveMaxBytes(options.maxBytes);
  let buffer: Buffer;
  if (input instanceof ArrayBuffer) {
    buffer = Buffer.from(input);
  } else if (input instanceof Uint8Array) {
    // 保留 Uint8Array 子视图的 offset/length，避免把整个底层 ArrayBuffer 当作视频数据。
    buffer = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  } else {
    throw new AnnotatedExportError(
      'invalid-input',
      '视频数据格式无效：需要 ArrayBuffer 或 Uint8Array',
    );
  }
  if (buffer.byteLength === 0) {
    throw new AnnotatedExportError('invalid-input', '录制数据为空，无法导出标注视频');
  }
  if (buffer.byteLength > maxBytes) {
    throw new AnnotatedExportError(
      'invalid-input',
      `录制数据过大（${formatByteLimit(buffer.byteLength)}），超过上限 ${formatByteLimit(maxBytes)}`,
    );
  }
  if (!isWebmBuffer(buffer)) {
    throw new AnnotatedExportError('invalid-input', '录制数据不是有效的 WebM 视频（缺少 EBML 头）');
  }
  return buffer;
}

/** 清理单个文件名主干：去掉目录部分/非法字符/视频扩展名，限制长度并规避 Windows 保留名。 */
function cleanNameStem(value: unknown): string {
  if (typeof value !== 'string') return '';
  // 取最后一个非空路径片段：兼容末尾带分隔符的路径（如 "C:\\bad\\"）和纯目录名。
  const segments = value.trim().split(/[\\/]/).filter((segment) => segment !== '');
  const lastSegment = segments[segments.length - 1] ?? '';
  let stem = lastSegment
    .replace(/[<>:"|?*\u0000-\u001f]/g, '_')
    .replace(VIDEO_EXTENSION_RE, '')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .trim();
  stem = Array.from(stem).slice(0, MAX_STEM_LENGTH).join('').trim();
  if (!stem || /^_+$/.test(stem)) return '';
  if (WINDOWS_RESERVED_NAME_RE.test(stem.split('.')[0])) stem = `_${stem}`;
  return stem;
}

/**
 * 把渲染层提供的默认文件名清理成安全的 MP4 文件名（仅文件名，不含目录）：
 * 去掉路径分隔符与非法字符、强制 .mp4 扩展名；空/非法时使用 fallbackStem。
 * 该名称只会作为保存对话框的 defaultPath 建议，最终写入路径由用户选择。
 */
export function sanitizeAnnotatedVideoName(
  name: unknown,
  fallbackStem: string = ANNOTATED_VIDEO_FALLBACK_STEM,
): string {
  const stem =
    cleanNameStem(name) || cleanNameStem(fallbackStem) || ANNOTATED_VIDEO_FALLBACK_STEM;
  return `${stem}${ANNOTATED_VIDEO_EXTENSION}`;
}

/**
 * 保证用户选定的保存路径以 .mp4 结尾（MP4 内容不写入其它扩展名的文件）：
 * 已有 .mp4（大小写不敏感）保持不变；末尾是 '.' 时补 mp4；其余追加 .mp4。
 */
export function ensureMp4Extension(filePath: string): string {
  if (typeof filePath !== 'string') throw new AnnotatedExportError('io', '保存路径无效');
  const trimmed = filePath.trim();
  if (!trimmed) throw new AnnotatedExportError('io', '保存路径为空');
  if (/\.mp4$/i.test(trimmed)) return trimmed;
  if (trimmed.endsWith('.')) return `${trimmed}mp4`;
  return `${trimmed}${ANNOTATED_VIDEO_EXTENSION}`;
}

/* ------------------------------------------------------------------ */
/* FFmpeg 转码                                                         */
/* ------------------------------------------------------------------ */

function resolveFfmpegPath(override: string | null | undefined): string {
  const candidate = override === undefined ? (ffmpegStatic as string | null) : override;
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    throw new AnnotatedExportError('ffmpeg', '未找到内置 FFmpeg，无法导出标注视频');
  }
  return candidate;
}

function resolvePreset(value: string | undefined): string {
  return typeof value === 'string' && X264_PRESETS.has(value)
    ? value
    : ANNOTATED_EXPORT_DEFAULTS.preset;
}

function resolveCrf(value: number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(51, Math.max(0, Math.round(value)));
  }
  return ANNOTATED_EXPORT_DEFAULTS.crf;
}

function stderrTail(stderr: string): string {
  return stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-2)
    .join('；')
    .slice(0, 400);
}

/** 校验输出文件确实是 MP4（ftyp box 位于偏移 4），防止把非预期内容重命名为 .mp4。 */
function hasMp4Header(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, 'r');
    const header = Buffer.alloc(12);
    const bytesRead = readSync(fd, header, 0, header.length, 0);
    return bytesRead >= 8 && header.subarray(4, 8).toString('latin1') === 'ftyp';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/** 异步删除临时文件；Windows 上 FFmpeg 刚退出时文件可能短暂被占用，做几次退避重试。 */
async function removeTempFile(filePath: string, attempts = 6, delayMs = 100): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await rm(filePath, { force: true });
      return;
    } catch (error) {
      if (attempt === attempts - 1) {
        console.warn('[annotated-export] 临时文件清理失败:', filePath, error);
        return;
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
    }
  }
}

/**
 * 把 WebM 字节转码为 H.264 MP4 并写入 outputPath（原子替换：先写同目录临时文件，成功后 rename）。
 * - 编码：libx264 / preset / crf / yuv420p / +faststart / 无音轨（-an）；
 * - 输入经 stdin 管道传入，不落额外的输入临时文件；
 * - 超时（timeoutMs）或取消（signal）会终止 FFmpeg，等待其退出后清理临时文件；
 * - 任何失败都不会留下目标文件或 `.part` 临时文件；失败原因通过 AnnotatedExportError 抛出。
 *
 * outputPath 由调用方（保存对话框）提供；本函数会校验其为绝对路径、父目录存在且不是目录。
 */
export async function transcodeToMp4(
  input: Uint8Array,
  outputPath: string,
  options: AnnotatedTranscodeOptions = {},
): Promise<AnnotatedTranscodeResult> {
  if (!(input instanceof Uint8Array) || input.byteLength === 0) {
    throw new AnnotatedExportError('invalid-input', '缺少待转码的视频数据');
  }
  if (typeof outputPath !== 'string' || outputPath.trim() === '') {
    throw new AnnotatedExportError('io', '保存路径为空');
  }
  if (!isAbsolute(outputPath)) {
    throw new AnnotatedExportError('io', '保存路径必须是绝对路径');
  }
  const targetPath = resolve(outputPath);
  const dir = dirname(targetPath);
  let dirIsDirectory = false;
  try {
    dirIsDirectory = statSync(dir).isDirectory();
  } catch {
    dirIsDirectory = false;
  }
  if (!dirIsDirectory) {
    throw new AnnotatedExportError('io', `保存目录不存在或无效：${dir}`);
  }
  try {
    if (existsSync(targetPath) && statSync(targetPath).isDirectory()) {
      throw new AnnotatedExportError('io', '保存路径是目录，无法覆盖');
    }
  } catch (error) {
    if (error instanceof AnnotatedExportError) throw error;
    throw new AnnotatedExportError('io', `无法检查保存路径：${errorMessage(error)}`);
  }

  const ffmpeg = resolveFfmpegPath(options.ffmpegPath);
  const timeoutMs = resolveTimeoutMs(options.timeoutMs);
  const preset = resolvePreset(options.preset);
  const crf = resolveCrf(options.crf);
  const signal = options.signal;
  if (signal?.aborted) throw new AnnotatedExportError('canceled', '已取消导出');

  const tempPath = join(
    dir,
    `${TEMP_FILE_PREFIX}${randomUUID().replace(/-/g, '').slice(0, 16)}.part`,
  );
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    'pipe:0',
    '-map',
    '0:v:0',
    // H.264 + yuv420p 要求宽高为偶数；奇数尺寸时裁掉 1 像素，避免编码器直接失败。
    '-vf',
    'scale=trunc(iw/2)*2:trunc(ih/2)*2',
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    '-f',
    'mp4',
    tempPath,
  ];

  const startedAt = Date.now();
  let stderr = '';
  try {
    const child = spawn(ffmpeg, args, {
      stdio: ['pipe', 'ignore', 'pipe'],
      windowsHide: true,
    });

    await new Promise<void>((resolvePromise, rejectPromise) => {
      let settled = false;
      let interrupted: AnnotatedExportError | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      let killRequested = false;

      const killChild = (): void => {
        if (killRequested) return;
        killRequested = true;
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      };
      const cleanup = (): void => {
        if (timer) clearTimeout(timer);
        if (forceTimer) clearTimeout(forceTimer);
        signal?.removeEventListener('abort', onAbort);
      };
      const finalize = (error?: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) rejectPromise(error);
        else resolvePromise();
      };
      /** 超时/取消：终止子进程，等 close 后再收尾（确保 Windows 上临时文件不再被占用）。 */
      const interrupt = (error: AnnotatedExportError): void => {
        if (settled || interrupted) return;
        interrupted = error;
        killChild();
        if (forceTimer) clearTimeout(forceTimer);
        forceTimer = setTimeout(() => finalize(interrupted ?? error), KILL_WAIT_MS);
      };
      const onAbort = (): void => interrupt(new AnnotatedExportError('canceled', '已取消导出'));

      child.once('error', (error) => {
        if (interrupted) {
          finalize(interrupted);
          return;
        }
        finalize(new AnnotatedExportError('ffmpeg', `FFmpeg 启动失败：${error.message}`));
      });
      child.once('close', (code, exitSignal) => {
        if (interrupted) {
          finalize(interrupted);
          return;
        }
        if (code === 0) {
          finalize();
          return;
        }
        const tail = stderrTail(stderr);
        finalize(
          new AnnotatedExportError(
            'ffmpeg',
            `FFmpeg 转码失败（退出码 ${code ?? exitSignal ?? '未知'}）${tail ? `：${tail}` : ''}`,
          ),
        );
      });
      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderr = (stderr + chunk.toString()).slice(-4000);
      });
      // FFmpeg 提前退出时继续写入会触发 EPIPE；由 close/error 统一收尾。
      child.stdin?.on('error', () => undefined);

      timer = setTimeout(
        () => interrupt(new AnnotatedExportError('timeout', `视频转码超时（${timeoutMs}ms）`)),
        timeoutMs,
      );
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        options.onSpawn?.({ tempPath, pid: child.pid });
      } catch (error) {
        console.warn('[annotated-export] onSpawn 回调异常:', error);
      }
      try {
        child.stdin?.end(input);
      } catch (error) {
        interrupt(
          new AnnotatedExportError('ffmpeg', `向 FFmpeg 写入视频数据失败：${errorMessage(error)}`),
        );
      }
    });

    if (!existsSync(tempPath)) {
      throw new AnnotatedExportError('ffmpeg', 'FFmpeg 未生成输出文件');
    }
    const sizeBytes = statSync(tempPath).size;
    if (sizeBytes <= 0) {
      throw new AnnotatedExportError('ffmpeg', 'FFmpeg 输出文件为空');
    }
    if (!hasMp4Header(tempPath)) {
      throw new AnnotatedExportError('ffmpeg', 'FFmpeg 输出不是有效的 MP4 文件');
    }
    try {
      // libuv 在 Windows 上使用 MOVEFILE_REPLACE_EXISTING，可直接原子替换已存在的目标文件。
      renameSync(tempPath, targetPath);
    } catch (error) {
      throw new AnnotatedExportError('io', `保存视频失败：${errorMessage(error)}`);
    }
    return { path: targetPath, bytes: sizeBytes, elapsedMs: Date.now() - startedAt };
  } catch (error) {
    // 成功 rename 后临时文件已不存在，rm 为无害的 no-op；失败/超时/取消时清理半成品。
    await removeTempFile(tempPath);
    if (error instanceof AnnotatedExportError) throw error;
    throw new AnnotatedExportError('io', `保存视频失败：${errorMessage(error)}`);
  }
}

/* ------------------------------------------------------------------ */
/* IPC 编排（可单测，不依赖 Electron）                                    */
/* ------------------------------------------------------------------ */

/**
 * 标注视频导出的完整主流程：校验输入 → 让用户选择保存路径 → 转码并原子写入。
 * 输入校验失败时不会弹出保存对话框；用户取消对话框返回 { saved:false, canceled:true }；
 * 转码失败返回 { saved:false, error }；成功后返回 { saved:true, path, bytes }。
 * 取消（AbortSignal）映射为 canceled，不写任何文件。
 */
export async function saveAnnotatedVideo(
  input: unknown,
  defaultName: unknown,
  context: AnnotatedVideoExportContext,
): Promise<AnnotatedVideoExportResult> {
  let buffer: Buffer;
  try {
    buffer = normalizeAnnotatedVideoBuffer(input, { maxBytes: context.maxInputBytes });
  } catch (error) {
    return { saved: false, error: errorMessage(error) };
  }
  if (context.signal?.aborted) return { saved: false, canceled: true };

  const suggestedName = sanitizeAnnotatedVideoName(defaultName, context.fallbackStem);
  let chosenPath: string | null;
  try {
    chosenPath = await context.choosePath(suggestedName);
  } catch (error) {
    return { saved: false, error: `打开保存对话框失败：${errorMessage(error)}` };
  }
  if (!chosenPath) return { saved: false, canceled: true };
  if (context.signal?.aborted) return { saved: false, canceled: true };

  let targetPath: string;
  try {
    targetPath = ensureMp4Extension(chosenPath);
  } catch (error) {
    return { saved: false, error: errorMessage(error) };
  }

  try {
    const result = await transcodeToMp4(buffer, targetPath, context);
    return { saved: true, path: result.path, bytes: result.bytes };
  } catch (error) {
    if (error instanceof AnnotatedExportError && error.code === 'canceled') {
      return { saved: false, canceled: true };
    }
    return { saved: false, error: errorMessage(error) };
  }
}
