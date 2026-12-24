/**
 * 标注视频导出（v1.2）单测：
 * - 输入校验（类型/大小/空/WebM 魔数）、默认文件名与 .mp4 扩展名；
 * - 真实 ffmpeg-static：合成 WebM → H.264/yuv420p/faststart MP4；
 * - 取消（对话框取消 / 已中止信号 / 转码中 abort）、超时、FFmpeg 缺失、坏数据；
 * - 失败/取消不产生成品、不残留临时文件；成功覆盖已有目标。
 * 全部使用临时目录，不触碰真实用户目录。
 */
import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  ANNOTATED_EXPORT_DEFAULTS,
  AnnotatedExportError,
  ensureMp4Extension,
  normalizeAnnotatedVideoBuffer,
  sanitizeAnnotatedVideoName,
  saveAnnotatedVideo,
  transcodeToMp4,
} from '../src/main/annotatedExport';

const FFMPEG = ffmpegStatic as string | null;
const tempDirs: string[] = [];
let sharedDir = '';
let WEBM: Buffer;

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ar-annotated-'));
  tempDirs.push(dir);
  return dir;
}

function requireFfmpeg(): string {
  if (!FFMPEG) throw new Error('ffmpeg-static 不可用，无法运行转码测试');
  return FFMPEG;
}

/** 用 ffmpeg 的 lavfi testsrc 生成一段小尺寸 WebM（VP9），作为“渲染层录制数据”。 */
function generateWebm(outPath: string): Buffer {
  execFileSync(
    requireFfmpeg(),
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=160x120:rate=10:duration=1',
      '-c:v',
      'libvpx-vp9',
      '-b:v',
      '0',
      '-crf',
      '40',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-pix_fmt',
      'yuv420p',
      '-an',
      '-f',
      'webm',
      outPath,
    ],
    { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
  );
  return readFileSync(outPath);
}

/** 用 ffmpeg 解码并读取流信息（stderr 含 Video: h264 ... yuv420p）。 */
function probeVideo(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      requireFfmpeg(),
      ['-hide_banner', '-i', filePath, '-f', 'null', '-'],
      { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        if (error) reject(error);
        else resolve(stderr);
      },
    );
  });
}

/** 解析 MP4 顶层 box 类型序列（用于验证 faststart：moov 在 mdat 之前）。 */
function topLevelBoxTypes(buffer: Buffer): string[] {
  const types: string[] = [];
  let offset = 0;
  while (offset + 8 <= buffer.length && types.length < 32) {
    let size = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    types.push(type);
    if (size === 1) {
      if (offset + 16 > buffer.length) break;
      size = buffer.readUInt32BE(offset + 8) * 2 ** 32 + buffer.readUInt32BE(offset + 12);
    } else if (size === 0) {
      break;
    }
    if (size < 8) break;
    offset += size;
  }
  return types;
}

function captureExportError(fn: () => unknown): AnnotatedExportError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AnnotatedExportError);
    return error as AnnotatedExportError;
  }
  throw new Error('预期抛出 AnnotatedExportError，但函数正常返回');
}

beforeAll(() => {
  sharedDir = makeTempDir();
  WEBM = generateWebm(join(sharedDir, 'input.webm'));
  expect(WEBM.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
  expect(WEBM.length).toBeGreaterThan(100);
}, 90_000);

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* ignore */
    }
  }
});

afterAll(() => {
  // afterEach 已清理；这里仅兜底 sharedDir（若 beforeAll 失败时它仍是空字符串）。
  if (sharedDir && existsSync(sharedDir)) {
    try {
      rmSync(sharedDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* ignore */
    }
  }
});

describe('标注视频导出 — 输入校验 / 文件名', () => {
  it('仅接受非空、未超限且带 EBML 头的 ArrayBuffer / Uint8Array', () => {
    const header = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
    expect(normalizeAnnotatedVideoBuffer(header).equals(header)).toBe(true);
    const asArrayBuffer = header.buffer.slice(header.byteOffset, header.byteOffset + header.byteLength);
    expect(normalizeAnnotatedVideoBuffer(asArrayBuffer).equals(header)).toBe(true);
    // 子视图只取自己的 offset/length，不应把底层数组其余字节当视频数据
    const padded = Buffer.concat([Buffer.from([1, 2, 3]), header, Buffer.from([9, 9])]);
    const view = new Uint8Array(padded.buffer, padded.byteOffset + 3, header.length);
    expect(normalizeAnnotatedVideoBuffer(view).equals(header)).toBe(true);
    // 恰好等于上限允许
    expect(normalizeAnnotatedVideoBuffer(header, { maxBytes: header.length }).length).toBe(header.length);

    const badType = captureExportError(() => normalizeAnnotatedVideoBuffer('not-a-buffer'));
    expect(badType.code).toBe('invalid-input');
    expect(badType.message).toMatch(/ArrayBuffer 或 Uint8Array/);
    for (const bad of [null, undefined, 42, {}, ['a'], new DataView(header.buffer), new Uint16Array(4)]) {
      const error = captureExportError(() => normalizeAnnotatedVideoBuffer(bad));
      expect(error.code).toBe('invalid-input');
      expect(error.message).toMatch(/ArrayBuffer 或 Uint8Array/);
    }

    const empty = captureExportError(() => normalizeAnnotatedVideoBuffer(new Uint8Array(0)));
    expect(empty.message).toMatch(/录制数据为空/);

    const notWebm = captureExportError(() => normalizeAnnotatedVideoBuffer(Buffer.from('not-a-webm-video')));
    expect(notWebm.code).toBe('invalid-input');
    expect(notWebm.message).toMatch(/WebM/);

    const tooLarge = captureExportError(() =>
      normalizeAnnotatedVideoBuffer(header, { maxBytes: header.length - 1 }),
    );
    expect(tooLarge.code).toBe('invalid-input');
    expect(tooLarge.message).toMatch(/过大/);
    expect(tooLarge.message).toMatch(/上限/);
  });

  it('默认文件名：去目录/非法字符/视频扩展名，强制 .mp4，规避 Windows 保留名与超长', () => {
    expect(sanitizeAnnotatedVideoName('标注视频-20261223.webm')).toBe('标注视频-20261223.mp4');
    expect(sanitizeAnnotatedVideoName('C:\\Users\\me\\Desktop\\foo.MP4')).toBe('foo.mp4');
    // 路径穿越只保留最后一段，不留下任何分隔符
    expect(sanitizeAnnotatedVideoName('..\\..\\evil.webm')).toBe('evil.mp4');
    expect(sanitizeAnnotatedVideoName('../../etc/passwd')).toBe('passwd.mp4');
    const dirty = sanitizeAnnotatedVideoName('a/b:c*?"<>|d.webm');
    expect(dirty).not.toMatch(/[\\/:*?"<>|]/);
    expect(dirty.endsWith('.mp4')).toBe(true);
    // 空/纯空白回退到 fallbackStem；fallback 也非法时回退默认
    expect(sanitizeAnnotatedVideoName('')).toBe('标注视频.mp4');
    expect(sanitizeAnnotatedVideoName('   ', '安修卫士-标注视频-20261223-2030')).toBe(
      '安修卫士-标注视频-20261223-2030.mp4',
    );
    expect(sanitizeAnnotatedVideoName('..', '..')).toBe('标注视频.mp4');
    expect(sanitizeAnnotatedVideoName(null, 'C:\\bad\\')).toBe('bad.mp4');
    // Windows 保留设备名
    expect(sanitizeAnnotatedVideoName('CON.webm')).toBe('_CON.mp4');
    expect(sanitizeAnnotatedVideoName('lpt1')).toBe('_lpt1.mp4');
    // 超长截断（80 字符主干 + .mp4）
    expect(sanitizeAnnotatedVideoName(`${'x'.repeat(120)}.webm`)).toHaveLength(84);

    expect(ensureMp4Extension('C:\\out\\video')).toBe('C:\\out\\video.mp4');
    expect(ensureMp4Extension('C:\\out\\video.webm')).toBe('C:\\out\\video.webm.mp4');
    expect(ensureMp4Extension('C:\\out\\video.MP4')).toBe('C:\\out\\video.MP4');
    expect(ensureMp4Extension('C:\\out\\video.')).toBe('C:\\out\\video.mp4');
    expect(ensureMp4Extension('  C:\\out\\video.mp4  ')).toBe('C:\\out\\video.mp4');
    expect(captureExportError(() => ensureMp4Extension('   ')).message).toMatch(/保存路径为空/);
  });

  it('默认编码参数为 H.264 兼容设置', () => {
    expect(ANNOTATED_EXPORT_DEFAULTS.preset).toBe('veryfast');
    expect(ANNOTATED_EXPORT_DEFAULTS.crf).toBe(23);
    expect(ANNOTATED_EXPORT_DEFAULTS.maxInputBytes).toBeGreaterThan(0);
    expect(ANNOTATED_EXPORT_DEFAULTS.timeoutMs).toBeGreaterThan(0);
  });
});

describe('标注视频导出 — 真实 FFmpeg 转码', () => {
  it('WebM → H.264 MP4：yuv420p、faststart（moov 在 mdat 前）、覆盖已有目标、无临时残留', async () => {
    const dir = makeTempDir();
    const target = join(dir, 'annotated.mp4');
    writeFileSync(target, 'old-content');
    const result = await transcodeToMp4(WEBM, target, { timeoutMs: 30_000 });
    expect(result.path).toBe(target);
    expect(result.bytes).toBe(statSync(target).size);
    expect(result.bytes).toBeGreaterThan(1000);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    // 只留下成品，不残留 .part
    expect(readdirSync(dir)).toEqual(['annotated.mp4']);
    expect(existsSync(target)).toBe(true);
    expect(readFileSync(target, 'utf8')).not.toContain('old-content');

    const output = readFileSync(target);
    expect(output.subarray(4, 8).toString('latin1')).toBe('ftyp');
    const boxes = topLevelBoxTypes(output);
    expect(boxes).toContain('moov');
    expect(boxes).toContain('mdat');
    expect(boxes.indexOf('moov')).toBeGreaterThanOrEqual(0);
    expect(boxes.indexOf('mdat')).toBeGreaterThan(boxes.indexOf('moov'));

    const probe = await probeVideo(target);
    expect(probe).toMatch(/Video: h264/);
    expect(probe).toMatch(/yuv420p/);
    expect(probe).not.toMatch(/Video: vp9|Video: vp8/);
  }, 60_000);

  it('输出路径校验：相对路径、目标为目录、父目录不存在均拒绝，不落盘', async () => {
    const dir = makeTempDir();
    const sub = join(dir, 'subdir');
    mkdirSync(sub);
    await expect(transcodeToMp4(WEBM, 'relative-output.mp4')).rejects.toMatchObject({ code: 'io' });
    await expect(transcodeToMp4(WEBM, sub)).rejects.toMatchObject({ code: 'io' });
    await expect(transcodeToMp4(WEBM, join(dir, 'missing-dir', 'out.mp4'))).rejects.toMatchObject({
      code: 'io',
    });
    await expect(transcodeToMp4(new Uint8Array(0), join(dir, 'empty.mp4'))).rejects.toMatchObject({
      code: 'invalid-input',
    });
    expect(readdirSync(dir)).toEqual(['subdir']);
  });
});

describe('标注视频导出 — saveAnnotatedVideo 编排', () => {
  it('用户取消对话框：返回 canceled，不转码、不写盘', async () => {
    const dir = makeTempDir();
    let suggested: string | null = null;
    const result = await saveAnnotatedVideo(WEBM, '标注视频.webm', {
      choosePath: async (name) => {
        suggested = name;
        return null;
      },
    });
    expect(result).toEqual({ saved: false, canceled: true });
    expect(suggested).toBe('标注视频.mp4');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('输入非法时不弹保存对话框，直接返回错误', async () => {
    const dir = makeTempDir();
    let dialogCalled = false;
    const result = await saveAnnotatedVideo('not-a-buffer', 'x.webm', {
      choosePath: async () => {
        dialogCalled = true;
        return join(dir, 'x.mp4');
      },
    });
    expect(result.saved).toBe(false);
    expect(result.error).toMatch(/ArrayBuffer 或 Uint8Array/);
    expect(result.canceled).toBeUndefined();
    expect(dialogCalled).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('保存成功：对话框路径缺扩展名时补 .mp4，返回 path/bytes 且无临时残留', async () => {
    const dir = makeTempDir();
    let suggested: string | null = null;
    const result = await saveAnnotatedVideo(WEBM, '安修卫士-标注视频-20261223-2030.webm', {
      choosePath: async (name) => {
        suggested = name;
        return join(dir, '导出结果');
      },
      timeoutMs: 30_000,
    });
    expect(suggested).toBe('安修卫士-标注视频-20261223-2030.mp4');
    expect(result.saved).toBe(true);
    expect(result.canceled).toBeUndefined();
    expect(result.path).toBe(join(dir, '导出结果.mp4'));
    expect(result.bytes).toBe(statSync(join(dir, '导出结果.mp4')).size);
    expect(result.bytes).toBeGreaterThan(1000);
    expect(readdirSync(dir)).toEqual(['导出结果.mp4']);
    await expect(probeVideo(join(dir, '导出结果.mp4'))).resolves.toMatch(/Video: h264/);
  }, 60_000);

  it('坏 WebM 数据：返回明确 FFmpeg 错误，不生成成品、不残留临时文件', async () => {
    const dir = makeTempDir();
    const target = join(dir, 'broken.mp4');
    // 带合法 EBML 魔数但内容无效，确保通过输入校验后由 FFmpeg 失败
    const garbage = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(512, 0x7f)]);
    const result = await saveAnnotatedVideo(garbage, 'broken.webm', {
      choosePath: async () => target,
      timeoutMs: 20_000,
    });
    expect(result.saved).toBe(false);
    expect(result.error).toMatch(/FFmpeg|MP4/);
    expect(result.canceled).toBeUndefined();
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  }, 60_000);

  it('FFmpeg 不可用：返回启动失败错误，不残留文件', async () => {
    const dir = makeTempDir();
    const target = join(dir, 'missing-ffmpeg.mp4');
    const result = await saveAnnotatedVideo(WEBM, 'x.webm', {
      choosePath: async () => target,
      ffmpegPath: join(dir, 'no-such-ffmpeg.exe'),
    });
    expect(result.saved).toBe(false);
    expect(result.error).toMatch(/FFmpeg 启动失败|ENOENT|spawn/i);
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  }, 30_000);

  it('转码超时：终止 FFmpeg、返回超时错误，不残留临时文件', async () => {
    const dir = makeTempDir();
    const target = join(dir, 'timeout.mp4');
    const startedAt = Date.now();
    const result = await saveAnnotatedVideo(WEBM, 'x.webm', {
      choosePath: async () => target,
      timeoutMs: 1,
    });
    expect(result.saved).toBe(false);
    expect(result.error).toMatch(/超时/);
    expect(result.canceled).toBeUndefined();
    expect(Date.now() - startedAt).toBeLessThan(15_000);
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  }, 30_000);
});

describe('标注视频导出 — 取消', () => {
  it('已中止的信号：不弹对话框、不写盘，直接 canceled', async () => {
    const dir = makeTempDir();
    const controller = new AbortController();
    controller.abort();
    let dialogCalled = false;
    const result = await saveAnnotatedVideo(WEBM, 'x.webm', {
      choosePath: async () => {
        dialogCalled = true;
        return join(dir, 'aborted.mp4');
      },
      signal: controller.signal,
    });
    expect(result).toEqual({ saved: false, canceled: true });
    expect(dialogCalled).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('转码中 abort：终止 FFmpeg、清理已创建的临时文件、返回 canceled', async () => {
    const dir = makeTempDir();
    const target = join(dir, 'mid-abort.mp4');
    const controller = new AbortController();
    let spawnedTemp: string | null = null;
    let spawnedPid: number | undefined;
    const result = await saveAnnotatedVideo(WEBM, 'x.webm', {
      choosePath: async () => target,
      signal: controller.signal,
      onSpawn: (info) => {
        spawnedTemp = info.tempPath;
        spawnedPid = info.pid;
        // 子进程刚启动就取消：验证运行中的 FFmpeg 被终止且临时文件被清理
        controller.abort();
      },
    });
    expect(result).toEqual({ saved: false, canceled: true });
    expect(spawnedTemp).toBeTruthy();
    expect(spawnedTemp!.startsWith(join(dir, '.annotated-'))).toBe(true);
    expect(spawnedTemp!.endsWith('.part')).toBe(true);
    expect(spawnedPid).toBeGreaterThan(0);
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  }, 30_000);
});
