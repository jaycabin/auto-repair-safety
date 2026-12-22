import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import ffmpegStatic from 'ffmpeg-static';
import type { RtspStartResult, RtspStatus } from '../shared/types';

export interface RtspCallbacks {
  onFrame: (frame: { dataUrl: string; width: number; height: number; timestamp: number }) => void;
  onStatus: (status: RtspStatus) => void;
}

/** 从 JPEG 字节流中拆出若干完整 JPEG 帧，返回剩余未完成部分。 */
export function parseJpegFrames(buffer: Buffer): { frames: Buffer[]; rest: Buffer } {
  const frames: Buffer[] = [];
  let rest = buffer;
  for (;;) {
    const start = rest.indexOf(Buffer.from([0xff, 0xd8]));
    if (start < 0) {
      // 保留可能的 0xff 尾字节，等待下一块数据
      rest = rest.length > 1 ? Buffer.from([rest[rest.length - 1]]) : rest.subarray(rest.length);
      break;
    }
    const end = rest.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
    if (end < 0) {
      rest = rest.subarray(start);
      break;
    }
    frames.push(Buffer.from(rest.subarray(start, end + 2)));
    rest = rest.subarray(end + 2);
  }
  return { frames, rest };
}

/** 读取 JPEG 的 SOF 段获取宽高；无法解析返回 null。 */
export function jpegDimensions(data: Buffer): { width: number; height: number } | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < data.length) {
    if (data[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = data[offset + 1];
    while (marker === 0xff && offset + 2 < data.length) {
      offset += 1;
      marker = data[offset + 1];
    }
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > data.length) break;
    const length = data.readUInt16BE(offset);
    const isSof = [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker);
    if (isSof) {
      if (offset + 7 > data.length) return null;
      const height = data.readUInt16BE(offset + 3);
      const width = data.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    if (length < 2) break;
    offset += length;
  }
  return null;
}

/**
 * RTSP → JPEG 帧：调用 FFmpeg 解码，按 JPEG 帧推送。
 * 说明：内置 ffmpeg-static 为 GPL-3.0-or-later 构建，发布前需按许可证评估。
 */
export class RtspStream {
  private proc: ChildProcessByStdio<null, Readable, Readable> | null = null;
  private remainder: Buffer = Buffer.alloc(0);
  private stopping = false;
  private stderrTail = '';
  private callbacks: RtspCallbacks | null = null;
  private generation = 0;

  get running(): boolean {
    return !!this.proc;
  }

  start(url: string, callbacks: RtspCallbacks): RtspStartResult {
    const raw = url.trim();
    if (!/^rtsps?:\/\/[^\s]+$/i.test(raw)) {
      return { ok: false, error: '请输入有效的 RTSP 地址（rtsp:// 或 rtsps://）' };
    }
    if (!ffmpegStatic) {
      return { ok: false, error: '未找到内置 FFmpeg，可执行文件可能不完整' };
    }
    this.stop();
    this.stopping = false;
    this.remainder = Buffer.alloc(0);
    this.stderrTail = '';
    this.callbacks = callbacks;
    const generation = ++this.generation;

    const args = [
      '-hide_banner',
      '-loglevel',
      'warning',
      '-nostdin',
      '-rtsp_transport',
      'tcp',
      '-i',
      raw,
      '-an',
      '-sn',
      '-dn',
      '-vf',
      'fps=8,scale=960:-2',
      '-c:v',
      'mjpeg',
      '-q:v',
      '4',
      '-f',
      'image2pipe',
      'pipe:1',
    ];

    try {
      const proc = spawn(ffmpegStatic, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      this.proc = proc;
      proc.stdout.on('data', (chunk: Buffer) => this.onStdout(Buffer.from(chunk), generation));
      proc.stderr.on('data', (chunk: Buffer) => {
        if (generation !== this.generation) return;
        this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-1600);
      });
      proc.on('error', (error) => {
        if (generation !== this.generation) return;
        this.generation += 1;
        this.proc = null;
        callbacks.onStatus({ running: false, error: `RTSP 解码启动失败：${error.message}` });
      });
      proc.on('close', (code) => {
        if (generation !== this.generation) return;
        this.proc = null;
        if (!this.stopping) {
          const lastLine = this.stderrTail
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-2)
            .join('；');
          callbacks.onStatus({
            running: false,
            error: lastLine ? `RTSP 连接中断：${lastLine.slice(0, 300)}` : `RTSP 连接中断（FFmpeg 退出码 ${code ?? '未知'}）`,
          });
        }
      });
      return { ok: true };
    } catch (error) {
      this.proc = null;
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  stop(): void {
    this.generation += 1;
    this.stopping = true;
    const proc = this.proc;
    this.proc = null;
    this.remainder = Buffer.alloc(0);
    this.stderrTail = '';
    if (proc) {
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
    }
    if (this.callbacks) {
      const callbacks = this.callbacks;
      this.callbacks = null;
      callbacks.onStatus({ running: false });
    }
  }

  private onStdout(chunk: Buffer, generation: number): void {
    if (generation !== this.generation || !this.callbacks) return;
    this.remainder = Buffer.concat([this.remainder, chunk]);
    const { frames, rest } = parseJpegFrames(this.remainder);
    this.remainder = rest;
    for (const frame of frames) {
      const dims = jpegDimensions(frame);
      if (!dims) continue;
      this.callbacks.onFrame({
        dataUrl: `data:image/jpeg;base64,${frame.toString('base64')}`,
        width: dims.width,
        height: dims.height,
        timestamp: Date.now(),
      });
    }
  }
}
