/**
 * 画面健康（#4）单测：黑屏 / 遮挡 / 冻结的平滑确认与恢复、静态文件不判冻结、
 * camera 独立状态、单帧读取失败、source 切换与 reset。全部用合成 JPEG + jpeg-js 真实解码。
 */
import { describe, expect, it } from 'vitest';
import { encode } from 'jpeg-js';
import { FRAME_HEALTH_DEFAULTS, FrameHealthMonitor } from '../src/main/frameHealth';

type RGB = [number, number, number];

function makeJpeg(
  width: number,
  height: number,
  pixel: (x: number, y: number) => RGB,
): Uint8Array {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      const offset = (y * width + x) * 4;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = 255;
    }
  }
  return encode({ data, width, height }, 80).data;
}

function solid(rgb: RGB): Uint8Array {
  return makeJpeg(320, 240, () => rgb);
}

/** 高频纹理画面；shift 改变亮度图案，用于制造“有运动”的正常帧。 */
function textured(shift: number): Uint8Array {
  return makeJpeg(320, 240, (x, y) => {
    const v = (x * 7 + y * 13 + shift * 37) % 240;
    return [v, (v * 3 + shift * 17) % 256, (v * 5 + 40) % 256];
  });
}

const BLACK = solid([0, 0, 0]);
const COVERED = solid([128, 128, 128]);
const NORMAL = textured(0);

describe('FrameHealthMonitor：黑屏', () => {
  it('单帧黑屏不翻转；持续 1s 才报 black；恢复需连续正常 1.5s', () => {
    const monitor = new FrameHealthMonitor();
    const at = (now: number, jpeg: Uint8Array) =>
      monitor.check({ cameraId: 'cam-a', jpeg, source: 'file', now });

    expect(at(0, NORMAL).state).toBe('ok');
    // 单帧/零散黑屏不触发。
    expect(at(500, BLACK).state).toBe('ok');
    expect(at(1000, NORMAL).state).toBe('ok');
    expect(at(1200, BLACK).state).toBe('ok');
    expect(at(1500, NORMAL).state).toBe('ok');
    expect(at(2000, BLACK).state).toBe('ok');

    const confirmed = at(3000, BLACK);
    expect(confirmed.state).toBe('black');
    expect(confirmed.since).toBe(2000);
    expect(confirmed.luma).toBeLessThanOrEqual(5);
    expect(confirmed.motion).toBeCloseTo(0, 2);

    // 持续黑屏：since 不变。
    const still = at(3200, BLACK);
    expect(still.state).toBe('black');
    expect(still.since).toBe(2000);

    // 恢复：正常帧需连续 1.5s 才回到 ok。
    expect(at(4000, NORMAL).state).toBe('black');
    expect(at(5000, NORMAL).state).toBe('black');
    const recovered = at(5500, NORMAL);
    expect(recovered.state).toBe('ok');
    expect(recovered.since).toBeUndefined();
    expect(recovered.luma).toBeGreaterThan(80);
  });
});

describe('FrameHealthMonitor：遮挡', () => {
  it('低纹理画面持续 1s 报 covered；单次遮挡不报；恢复需 1.5s 正常纹理', () => {
    const monitor = new FrameHealthMonitor();
    const at = (now: number, jpeg: Uint8Array) =>
      monitor.check({ cameraId: 'cam-c', jpeg, source: 'file', now });

    expect(at(0, NORMAL).state).toBe('ok');
    // 一次遮挡（500ms）后恢复正常 → 不报。
    expect(at(1000, COVERED).state).toBe('ok');
    expect(at(1500, NORMAL).state).toBe('ok');
    // 持续遮挡：从 2000 开始，3000 确认。
    expect(at(2000, COVERED).state).toBe('ok');
    const confirmed = at(3000, COVERED);
    expect(confirmed.state).toBe('covered');
    expect(confirmed.since).toBe(2000);
    expect(confirmed.luma).toBeGreaterThan(100);
    expect(confirmed.luma).toBeLessThan(150);

    expect(at(4500, NORMAL).state).toBe('covered');
    expect(at(5500, NORMAL).state).toBe('covered');
    const recovered = at(6000, NORMAL);
    expect(recovered.state).toBe('ok');
    expect(recovered.since).toBeUndefined();
  });
});

describe('FrameHealthMonitor：冻结', () => {
  it('webcam 连续 5s 画面不变报 frozen，since 为冻结开始时刻；运动恢复后 1.5s 回到 ok', () => {
    const monitor = new FrameHealthMonitor();
    const at = (now: number, jpeg: Uint8Array) =>
      monitor.check({ cameraId: 'cam-w', jpeg, source: 'webcam', now });
    const frozenFrame = textured(2);

    expect(at(0, textured(0)).state).toBe('ok');
    expect(at(1000, textured(1)).state).toBe('ok');
    // 从 2000 起画面保持不变（与上一帧的比较在 3000 首次出现低 motion）。
    expect(at(2000, frozenFrame).state).toBe('ok');
    expect(at(3000, frozenFrame).state).toBe('ok');
    expect(at(4000, frozenFrame).state).toBe('ok');
    expect(at(5000, frozenFrame).state).toBe('ok');
    expect(at(6000, frozenFrame).state).toBe('ok');

    const confirmed = at(7000, frozenFrame);
    expect(confirmed.state).toBe('frozen');
    expect(confirmed.since).toBe(2000);
    expect(confirmed.motion).toBeCloseTo(0, 2);

    expect(at(7100, frozenFrame).state).toBe('frozen');
    // 恢复运动：从 8000 起需连续 1.5s 有变化。
    expect(at(8000, textured(3)).state).toBe('frozen');
    const recovered = at(9500, textured(4));
    expect(recovered.state).toBe('ok');
    expect(recovered.since).toBeUndefined();
    expect(recovered.motion).toBeGreaterThan(FRAME_HEALTH_DEFAULTS.frozenMotion);
  });

  it("source='file' 与未传 source 时不判冻结（静态本地视频不误报）", () => {
    const fileMonitor = new FrameHealthMonitor();
    for (const now of [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000]) {
      const out = fileMonitor.check({ cameraId: 'cam-file', jpeg: NORMAL, source: 'file', now });
      expect(out.state).toBe('ok');
    }
    const unknownMonitor = new FrameHealthMonitor();
    for (const now of [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000]) {
      const out = unknownMonitor.check({ cameraId: 'cam-unknown', jpeg: NORMAL, now });
      expect(out.state).toBe('ok');
    }
  });

  it('source 从 webcam 切到 file 时清空冻结/异常状态', () => {
    const monitor = new FrameHealthMonitor();
    const frozenFrame = textured(2);
    const at = (now: number, jpeg: Uint8Array, source: 'webcam' | 'file') =>
      monitor.check({ cameraId: 'cam-w', jpeg, source, now });
    at(0, textured(0), 'webcam');
    at(1000, textured(1), 'webcam');
    at(2000, frozenFrame, 'webcam');
    at(3000, frozenFrame, 'webcam');
    at(4000, frozenFrame, 'webcam');
    at(5000, frozenFrame, 'webcam');
    at(6000, frozenFrame, 'webcam');
    expect(at(7000, frozenFrame, 'webcam').state).toBe('frozen');

    // 切到 file：状态归零，不再冻结。
    const switched = at(8000, frozenFrame, 'file');
    expect(switched.state).toBe('ok');
    expect(switched.since).toBeUndefined();
    expect(at(9000, frozenFrame, 'file').state).toBe('ok');
  });
});

describe('FrameHealthMonitor：状态隔离与异常输入', () => {
  it('按 cameraId 独立维护状态；reset(cameraId) 只清指定 camera', () => {
    const monitor = new FrameHealthMonitor();
    // camera-a 持续黑屏；camera-b 正常。
    for (const now of [0, 1000]) {
      monitor.check({ cameraId: 'cam-a', jpeg: BLACK, source: 'file', now });
      monitor.check({ cameraId: 'cam-b', jpeg: NORMAL, source: 'file', now });
    }
    expect(monitor.check({ cameraId: 'cam-a', jpeg: BLACK, source: 'file', now: 2000 }).state).toBe(
      'black',
    );
    expect(monitor.check({ cameraId: 'cam-b', jpeg: NORMAL, source: 'file', now: 2000 }).state).toBe(
      'ok',
    );

    monitor.reset('cam-a');
    expect(monitor.check({ cameraId: 'cam-a', jpeg: NORMAL, source: 'file', now: 3000 }).state).toBe(
      'ok',
    );
    // 重新开始计数：单帧黑屏不报。
    expect(monitor.check({ cameraId: 'cam-a', jpeg: BLACK, source: 'file', now: 3500 }).state).toBe(
      'ok',
    );
    // 未受影响的 camera-b 保持正常。
    expect(monitor.check({ cameraId: 'cam-b', jpeg: NORMAL, source: 'file', now: 4000 }).state).toBe(
      'ok',
    );

    monitor.reset();
    expect(monitor.check({ cameraId: 'cam-a', jpeg: BLACK, source: 'file', now: 5000 }).state).toBe(
      'ok',
    );
  });

  it('单帧读取失败：返回 detail、不改变已确认状态与 since', () => {
    const monitor = new FrameHealthMonitor();
    const at = (now: number, jpeg: Uint8Array) =>
      monitor.check({ cameraId: 'cam-x', jpeg, source: 'file', now });
    at(0, BLACK);
    at(1000, BLACK);
    expect(at(2000, BLACK).state).toBe('black');
    const failed = at(3000, new Uint8Array([1, 2, 3, 4]));
    expect(failed.state).toBe('black');
    expect(failed.since).toBe(0);
    expect(failed.detail).toMatch(/画面读取失败/);
    expect(failed.luma).toBeUndefined();
    expect(failed.motion).toBeUndefined();

    // 失败帧不打断恢复计时：4000 起正常 1.5s。
    expect(at(4000, NORMAL).state).toBe('black');
    expect(at(5500, NORMAL).state).toBe('ok');

    const okMonitor = new FrameHealthMonitor();
    const bad = okMonitor.check({
      cameraId: 'cam-y',
      jpeg: new Uint8Array([1, 2, 3, 4]),
      source: 'file',
      now: 1000,
    });
    expect(bad.state).toBe('ok');
    expect(bad.detail).toMatch(/画面读取失败/);
  });

  it('构造参数可覆盖阈值（用于现场调参）', () => {
    const monitor = new FrameHealthMonitor({
      blackLuma: 50,
      abnormalConfirmMs: 0,
    });
    // luma≈22 的暗蓝纯色：在默认阈值下不算黑屏，blackLuma=50 时按黑屏处理；
    // abnormalConfirmMs=0 时首帧即确认。
    const darkBlue = solid([10, 20, 60]);
    const out = monitor.check({ cameraId: 'cam-t', jpeg: darkBlue, source: 'file', now: 1000 });
    expect(out.state).toBe('black');
    expect(out.since).toBe(1000);
  });
});
