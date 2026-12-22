/**
 * 事件前后短视频录制（#6）单测：
 * 用合成 JPEG 帧 + 真实 ffmpeg-static 验证：窗口选帧、WebM 生成且可被 ffmpeg 解码、
 * 定时器兜底收尾、无事件不落盘、同帧多事件/去重、reset、dispose、错误回调与文件名清理。
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import { encode } from 'jpeg-js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CLIP_RECORDER_DEFAULTS,
  ClipRecorder,
  clipFileNameForEvent,
  type ClipErrorInfo,
  type ClipReadyInfo,
  type ClipRecorderOptions,
} from '../src/main/clipRecorder';

const FFMPEG = ffmpegStatic as string | null;
const WAIT_MS = 30_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeoutMs = WAIT_MS): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待片段回调超时');
    await sleep(20);
  }
}

function makeClipsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ar-clips-'));
  tempDirs.push(dir);
  return dir;
}

/** 合成 160×120 动态条纹帧；index 变化带来明显画面变化。 */
function makeFrame(index: number): Buffer {
  const width = 160;
  const height = 120;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const light = (Math.floor((x + index * 16) / 20) + Math.floor(y / 20)) % 2 === 0 ? 220 : 35;
      data[offset] = light;
      data[offset + 1] = (light + index * 20) % 256;
      data[offset + 2] = (light + 80) % 256;
      data[offset + 3] = 255;
    }
  }
  return encode({ data, width, height }, 70).data;
}

const tempDirs: string[] = [];
const recorders: ClipRecorder[] = [];

function setup(
  clipsDir: string,
  options: Partial<ClipRecorderOptions> = {},
): { recorder: ClipRecorder; ready: ClipReadyInfo[]; errors: ClipErrorInfo[] } {
  const ready: ClipReadyInfo[] = [];
  const errors: ClipErrorInfo[] = [];
  const recorder = new ClipRecorder({
    clipsDir,
    onClipReady: (info) => ready.push(info),
    onError: (info) => errors.push(info),
    ...options,
  });
  recorders.push(recorder);
  return { recorder, ready, errors };
}

function expectWebmFile(path: string, sizeBytes: number): void {
  expect(existsSync(path)).toBe(true);
  expect(sizeBytes).toBeGreaterThan(100);
  expect(statSync(path).size).toBe(sizeBytes);
  // EBML magic：1A 45 DF A3。
  expect(readFileSync(path).subarray(0, 4).toString('hex')).toBe('1a45dfa3');
}

function probeDecodable(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!FFMPEG) {
      reject(new Error('ffmpeg-static 不可用'));
      return;
    }
    execFile(FFMPEG, ['-v', 'error', '-i', path, '-f', 'null', '-'], { timeout: 20_000 }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

afterEach(() => {
  for (const recorder of recorders.splice(0)) recorder.dispose();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('ClipRecorder', () => {
  it('按 triggeredAt±pre/post 选帧，真实 ffmpeg 编码出可解码 WebM，无 .part 残留', async () => {
    const clipsDir = makeClipsDir();
    const { recorder, ready, errors } = setup(clipsDir, { preMs: 900, postMs: 900 });
    const base = Date.now();
    // 窗口 [base-900, base+900] 内应包含 -800/-400/0/+400 四帧；-1200 与 +1200 在窗口外。
    for (const [offset, index] of [
      [-1200, 0],
      [-800, 1],
      [-400, 2],
      [0, 3],
    ] as const) {
      recorder.pushFrame('cam-1', makeFrame(index), base + offset);
    }
    recorder.onEvents('cam-1', [{ id: 'evt-clip-window', triggeredAt: base }]);
    for (const [offset, index] of [
      [400, 4],
      [1200, 5],
    ] as const) {
      recorder.pushFrame('cam-1', makeFrame(index), base + offset);
    }

    await waitFor(() => ready.length + errors.length > 0);
    expect(errors).toEqual([]);
    expect(ready).toHaveLength(1);
    const info = ready[0];
    expect(info.eventId).toBe('evt-clip-window');
    expect(info.cameraId).toBe('cam-1');
    expect(info.clipFile).toBe('evt-clip-window.webm');
    expect(info.path).toBe(join(clipsDir, 'evt-clip-window.webm'));
    expect(info.frameCount).toBe(4);
    expect(info.triggeredAt).toBe(base);
    expect(info.durationMs).toBeGreaterThan(0);
    expectWebmFile(info.path, info.sizeBytes);
    expect(readdirSync(clipsDir).filter((name) => name.endsWith('.part'))).toEqual([]);
    expect(recorder.pendingCount).toBe(0);
    await probeDecodable(info.path);
  }, 60_000);

  it('无后续帧时由定时器在 post 窗口后兜底收尾', async () => {
    const clipsDir = makeClipsDir();
    const { recorder, ready, errors } = setup(clipsDir, { preMs: 100, postMs: 80 });
    const base = Date.now();
    recorder.pushFrame('cam-2', makeFrame(0), base - 50);
    recorder.pushFrame('cam-2', makeFrame(1), base);
    recorder.onEvents('cam-2', [{ id: 'evt-timer', triggeredAt: base }]);

    await waitFor(() => ready.length + errors.length > 0, 10_000);
    expect(errors).toEqual([]);
    expect(ready).toHaveLength(1);
    expect(ready[0].eventId).toBe('evt-timer');
    expect(ready[0].frameCount).toBe(2);
    expectWebmFile(ready[0].path, ready[0].sizeBytes);
    await probeDecodable(ready[0].path);
  }, 60_000);

  it('无事件不落盘、无待处理任务', async () => {
    const clipsDir = makeClipsDir();
    const { recorder } = setup(clipsDir, { preMs: 100, postMs: 80 });
    const base = Date.now();
    for (let i = 0; i < 5; i++) recorder.pushFrame('cam-3', makeFrame(i), base + i * 40);
    await sleep(400);
    expect(readdirSync(clipsDir)).toEqual([]);
    expect(recorder.pendingCount).toBe(0);
  }, 60_000);

  it('ffmpeg 不可用时走 onError，且不留成品/临时文件', async () => {
    const clipsDir = makeClipsDir();
    const { recorder, ready, errors } = setup(clipsDir, {
      preMs: 100,
      postMs: 100,
      ffmpegPath: join(clipsDir, 'no-such-ffmpeg'),
    });
    const base = Date.now();
    recorder.pushFrame('cam-4', makeFrame(0), base - 50);
    recorder.pushFrame('cam-4', makeFrame(1), base);
    recorder.onEvents('cam-4', [{ id: 'evt-err', triggeredAt: base }]);
    // 越过 post 窗口，触发收尾编码。
    recorder.pushFrame('cam-4', makeFrame(2), base + 200);

    await waitFor(() => ready.length + errors.length > 0, 10_000);
    expect(ready).toHaveLength(0);
    expect(errors).toHaveLength(1);
    expect(errors[0].eventId).toBe('evt-err');
    expect(errors[0].cameraId).toBe('cam-4');
    expect(errors[0].error).toMatch(/FFmpeg|ENOENT|spawn/i);
    expect(existsSync(join(clipsDir, 'evt-err.webm'))).toBe(false);
    expect(readdirSync(clipsDir)).toEqual([]);
  }, 60_000);

  it('同帧多事件各生成片段；重复登记同一 eventId 被忽略；maxConcurrent=1 时全部完成', async () => {
    const clipsDir = makeClipsDir();
    const { recorder, ready, errors } = setup(clipsDir, {
      preMs: 100,
      postMs: 100,
      maxConcurrent: 1,
    });
    const base = Date.now();
    recorder.pushFrame('cam-5', makeFrame(0), base - 50);
    recorder.pushFrame('cam-5', makeFrame(1), base);
    recorder.onEvents('cam-5', [
      { id: 'evt-a', triggeredAt: base },
      { id: 'evt-b', triggeredAt: base },
      { id: 'evt-a', triggeredAt: base },
    ]);
    // 收尾前重复登记同一事件 → 忽略。
    recorder.onEvents('cam-5', [{ id: 'evt-a', triggeredAt: base }]);
    recorder.pushFrame('cam-5', makeFrame(2), base + 200);

    await waitFor(() => ready.length + errors.length >= 2);
    expect(errors).toEqual([]);
    expect(ready).toHaveLength(2);
    expect(ready.map((info) => info.eventId).sort()).toEqual(['evt-a', 'evt-b']);
    expect(new Set(ready.map((info) => info.clipFile)).size).toBe(2);
    for (const info of ready) {
      expect(info.frameCount).toBe(2);
      expectWebmFile(info.path, info.sizeBytes);
      await probeDecodable(info.path);
    }
    expect(recorder.pendingCount).toBe(0);
  }, 90_000);

  it('reset(camera) 立即收尾并清空缓冲，旧帧不会混入后续事件', async () => {
    const clipsDir = makeClipsDir();
    const { recorder, ready, errors } = setup(clipsDir, { preMs: 200, postMs: 200 });
    const base = Date.now();
    recorder.pushFrame('cam-6', makeFrame(0), base - 100);
    recorder.pushFrame('cam-6', makeFrame(1), base);
    recorder.onEvents('cam-6', [{ id: 'evt-r1', triggeredAt: base }]);
    recorder.pushFrame('cam-6', makeFrame(2), base + 50);
    recorder.reset('cam-6');

    await waitFor(() => ready.length + errors.length >= 1);
    expect(errors).toEqual([]);
    expect(ready).toHaveLength(1);
    expect(ready[0].eventId).toBe('evt-r1');
    expect(ready[0].frameCount).toBe(3);

    // 缓冲已清空：新事件只含新帧。
    const later = base + 5000;
    recorder.pushFrame('cam-6', makeFrame(3), later);
    recorder.onEvents('cam-6', [{ id: 'evt-r2', triggeredAt: later }]);
    recorder.reset('cam-6');
    await waitFor(() => ready.length >= 2);
    expect(errors).toEqual([]);
    expect(ready[1].eventId).toBe('evt-r2');
    expect(ready[1].frameCount).toBe(1);
    for (const info of ready) {
      expectWebmFile(info.path, info.sizeBytes);
      await probeDecodable(info.path);
    }
  }, 90_000);

  it('dispose 清空定时器与待处理事件：不再回调、不落盘', async () => {
    const clipsDir = makeClipsDir();
    const { recorder, ready, errors } = setup(clipsDir, { preMs: 100, postMs: 100 });
    const base = Date.now();
    recorder.pushFrame('cam-7', makeFrame(0), base);
    recorder.onEvents('cam-7', [{ id: 'evt-dispose', triggeredAt: base }]);
    expect(recorder.pendingCount).toBe(1);
    recorder.dispose();
    expect(recorder.pendingCount).toBe(0);
    await sleep(900);
    expect(ready).toHaveLength(0);
    expect(errors).toHaveLength(0);
    expect(readdirSync(clipsDir)).toEqual([]);
  }, 60_000);

  it('没有可用帧时通过 onError 报告且不写文件', () => {
    const clipsDir = makeClipsDir();
    const { recorder, ready, errors } = setup(clipsDir, { preMs: 0, postMs: 0 });
    recorder.onEvents('cam-8', [{ id: 'evt-noframe', triggeredAt: Date.now() }]);
    recorder.reset('cam-8');
    expect(errors).toHaveLength(1);
    expect(errors[0].eventId).toBe('evt-noframe');
    expect(errors[0].error).toMatch(/没有可用的视频帧/);
    expect(ready).toHaveLength(0);
    expect(readdirSync(clipsDir)).toEqual([]);
  }, 60_000);

  it('片段文件名清理非法字符并固定 .webm；默认窗口 3s+3s', () => {
    expect(clipFileNameForEvent('evt-123-abc')).toBe('evt-123-abc.webm');
    expect(clipFileNameForEvent('evt/1:2 3')).toBe('evt_1_2_3.webm');
    expect(clipFileNameForEvent('')).toBe('event.webm');
    // 与 store.eventFileStem 一致：超长 id 截断到 80 字符。
    expect(clipFileNameForEvent('x'.repeat(100))).toBe(`${'x'.repeat(80)}.webm`);
    expect(CLIP_RECORDER_DEFAULTS.preMs).toBe(3000);
    expect(CLIP_RECORDER_DEFAULTS.postMs).toBe(3000);
    expect(CLIP_RECORDER_DEFAULTS.maxConcurrent).toBe(2);
  });
});
