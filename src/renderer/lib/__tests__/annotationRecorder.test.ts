import { describe, expect, it } from 'vitest';
import {
  ANNOTATION_CAPTURE_FPS,
  RECORDING_MIN_CHECK_WALL_MS,
  WEBM_MIME_CANDIDATES,
  annotationCanvasSize,
  defaultAnnotatedVideoName,
  formatRecordingClock,
  formatVideoBytes,
  isAnnotationRecorderSupported,
  isLocalVideoAtEnd,
  pickWebmMimeType,
  validateRecordingDuration,
} from '../annotationRecorder';

describe('标注录制纯函数', () => {
  it('只选择 WebM 编码；不支持的 MIME 被跳过，全部不支持时拒绝录制', () => {
    expect(pickWebmMimeType(() => true)).toBe(WEBM_MIME_CANDIDATES[0]);
    expect(pickWebmMimeType((mime) => mime === 'video/webm;codecs=vp8')).toBe(
      'video/webm;codecs=vp8',
    );
    expect(pickWebmMimeType((mime) => mime === 'video/webm')).toBe('video/webm');
    expect(pickWebmMimeType(() => false)).toBeNull();
    expect(pickWebmMimeType(undefined as unknown as (mime: string) => boolean)).toBeNull();
    expect(
      pickWebmMimeType((mime) => {
        if (mime.includes('vp9')) throw new Error('probe failed');
        return mime === 'video/webm;codecs=vp8';
      }),
    ).toBe('video/webm;codecs=vp8');
  });

  it('录制画布保持宽高比、宽度上限 640、宽高均为偶数', () => {
    expect(annotationCanvasSize({ width: 1920, height: 1080 })).toEqual({
      width: 640,
      height: 360,
    });
    expect(annotationCanvasSize({ width: 960, height: 540 })).toEqual({
      width: 640,
      height: 360,
    });
    expect(annotationCanvasSize({ width: 641, height: 361 })).toEqual({
      width: 640,
      height: 360,
    });
    expect(annotationCanvasSize({ width: 0, height: 0 })).toEqual({
      width: 640,
      height: 360,
    });
    const odd = annotationCanvasSize({ width: 1001, height: 563 });
    expect(odd.width % 2).toBe(0);
    expect(odd.height % 2).toBe(0);
    expect(odd.width).toBeLessThanOrEqual(640);
    // 4:3 画面按比例缩放：800×600 → 640×480
    expect(annotationCanvasSize({ width: 800, height: 600 })).toEqual({
      width: 640,
      height: 480,
    });
  });

  it('录制计时与文件名', () => {
    expect(formatRecordingClock(0)).toBe('00:00');
    expect(formatRecordingClock(59_999)).toBe('00:59');
    expect(formatRecordingClock(61_000)).toBe('01:01');
    expect(formatRecordingClock(3_600_000)).toBe('60:00');
    expect(formatRecordingClock(Number.NaN)).toBe('00:00');

    const now = new Date(2026, 11, 23, 21, 5, 9).getTime();
    expect(defaultAnnotatedVideoName('1 号工位', now)).toBe(
      '安修卫士-标注视频-1 号工位-20261223-210509.mp4',
    );
    expect(defaultAnnotatedVideoName('   ', now)).toBe(
      '安修卫士-标注视频-工位-20261223-210509.mp4',
    );
  });

  it('本地视频结束判定：至少录制 1.5 秒；循环播放临近结尾也视为结束', () => {
    expect(isLocalVideoAtEnd({ duration: 10, currentTime: 9.9 }, 1000)).toBe(false);
    expect(isLocalVideoAtEnd({ duration: 10, currentTime: 9.9 }, 2000)).toBe(true);
    expect(isLocalVideoAtEnd({ duration: 10, currentTime: 5 }, 2000)).toBe(false);
    expect(isLocalVideoAtEnd({ duration: 10, currentTime: 0 }, 2000)).toBe(false);
    expect(isLocalVideoAtEnd({ duration: 0, currentTime: 0, ended: true }, 2000)).toBe(true);
    expect(isLocalVideoAtEnd({ duration: 10, currentTime: 0, ended: true }, 2000)).toBe(true);
    expect(isLocalVideoAtEnd({ duration: 0, currentTime: 5 }, 2000)).toBe(false);
    expect(isLocalVideoAtEnd({ duration: 10, currentTime: 9.65 }, 2000)).toBe(false);
    expect(isLocalVideoAtEnd({ duration: 10, currentTime: 9.72 }, 2000)).toBe(true);
    expect(isLocalVideoAtEnd({ duration: 10, currentTime: Number.NaN }, 2000)).toBe(false);
  });

  it('导出体积展示', () => {
    expect(formatVideoBytes(0)).toBe('');
    expect(formatVideoBytes(1024)).toBe('1 KB');
    expect(formatVideoBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('Node 测试环境不具备 MediaRecorder/Canvas 捕获能力（安全降级）', () => {
    expect(isAnnotationRecorderSupported()).toBe(false);
  });
});

describe('录制时长校验（防止静默保存截短文件，F1-b）', () => {
  it('录制约定：自动捕获 10fps；仅对墙钟 ≥1.5s 的录制做校验', () => {
    expect(ANNOTATION_CAPTURE_FPS).toBe(10);
    expect(RECORDING_MIN_CHECK_WALL_MS).toBe(1500);
  });

  it('正常录制（墙钟 2.5s / 画面 2.6s / 400KB）通过校验', () => {
    expect(
      validateRecordingDuration({ wallMs: 2500, durationMs: 2600, bytes: 400_000 }),
    ).toEqual({ checked: true, ok: true, issue: null, message: null });
    // 与 T7 实测相近：墙钟 2518ms → MP4 2.60s，但 WebM 时长可能略短
    expect(
      validateRecordingDuration({ wallMs: 2518, durationMs: 2500, bytes: 400_000 }).ok,
    ).toBe(true);
  });

  it('截短录制（墙钟 2.5s / 画面 0.25s）被拒绝并给出可重试提示', () => {
    const result = validateRecordingDuration({
      wallMs: 2500,
      durationMs: 250,
      bytes: 40_000,
    });
    expect(result.checked).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.issue).toBe('short');
    expect(result.message).toContain('录制时长异常');
    expect(result.message).toContain('已取消导出');
    expect(result.message).toContain('请重试');
  });

  it('时长下限为 max(1000ms, 墙钟×60%)，并保留 100ms 取整余量', () => {
    // 墙钟 2500 → 期望 1500ms；duration + 100 < 1500 时拒绝
    expect(
      validateRecordingDuration({ wallMs: 2500, durationMs: 1399, bytes: 300_000 }).ok,
    ).toBe(false);
    expect(
      validateRecordingDuration({ wallMs: 2500, durationMs: 1400, bytes: 300_000 }).ok,
    ).toBe(true);
    // 墙钟 2000 → 期望 1200ms
    expect(
      validateRecordingDuration({ wallMs: 2000, durationMs: 1099, bytes: 300_000 }).ok,
    ).toBe(false);
    expect(
      validateRecordingDuration({ wallMs: 2000, durationMs: 1100, bytes: 300_000 }).ok,
    ).toBe(true);
  });

  it('墙钟 <1.5s 不校验（1s 级取消保存/错误反馈流程保持原行为）', () => {
    expect(
      validateRecordingDuration({ wallMs: 1000, durationMs: 100, bytes: 1000 }),
    ).toEqual({ checked: false, ok: true, issue: null, message: null });
    expect(
      validateRecordingDuration({ wallMs: 1499, durationMs: null, bytes: 100 }),
    ).toEqual({ checked: false, ok: true, issue: null, message: null });
  });

  it('空数据始终被拒绝', () => {
    const result = validateRecordingDuration({ wallMs: 2500, durationMs: 2500, bytes: 0 });
    expect(result.ok).toBe(false);
    expect(result.issue).toBe('empty');
    expect(result.message).toContain('未录制到有效画面');
    expect(
      validateRecordingDuration({ wallMs: 0, durationMs: null, bytes: -1 }).ok,
    ).toBe(false);
  });

  it('无法解析 WebM 时长时只拦截极小文件，不误伤正常录制', () => {
    expect(
      validateRecordingDuration({ wallMs: 2500, durationMs: null, bytes: 1000 }),
    ).toMatchObject({ checked: true, ok: false, issue: 'empty' });
    expect(
      validateRecordingDuration({ wallMs: 2500, durationMs: null, bytes: 100_000 }),
    ).toEqual({ checked: true, ok: true, issue: null, message: null });
    expect(
      validateRecordingDuration({ wallMs: 2500, durationMs: Number.NaN, bytes: 100_000 }).ok,
    ).toBe(true);
  });

  it('非法墙钟/字节数安全降级', () => {
    expect(
      validateRecordingDuration({ wallMs: Number.NaN, durationMs: 100, bytes: 1000 }),
    ).toEqual({ checked: false, ok: true, issue: null, message: null });
    expect(
      validateRecordingDuration({ wallMs: 2500, durationMs: -5, bytes: 100_000 }).checked,
    ).toBe(true);
  });
});
