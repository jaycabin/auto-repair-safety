/**
 * v1.2 扩展启发式单测（不加载 ONNX 模型）：
 * - 场景级 fire/smoke：合成火焰（暖色 + 闪烁）与烟雾（低饱和低纹理 + 漂移）图；
 *   静态暖色/静态灰色、人员框内区域不触发；时序状态重置与门控；
 * - 人员级 goggles/gloves/mask：由姿态关键点定位眼带/下半脸/手部，
 *   合成纯肤色 vs 深色护目镜/白色口罩/蓝色手套，验证正/负向证据与最小尺寸/可见性门控。
 */
import { describe, expect, it } from 'vitest';
import type {
  ExtendedRuleKey,
  Keypoint,
  NormalizedBox,
  RawDetection,
  RawPose,
} from '../src/shared/types';
import {
  ExtendedHeuristics,
  SCENE_HEURISTIC_THRESHOLDS,
  analyzePpeHeuristics,
  heuristicGridSize,
  type ExtendedHeuristicInput,
} from '../src/vision/heuristics';
import { HEURISTIC_THRESHOLDS } from '../src/vision/heuristicConstants';
import type { DecodedImage } from '../src/vision/yolo';

type RGB = [number, number, number];

function makeImage(width: number, height: number, pixel: (x: number, y: number) => RGB): DecodedImage {
  const data = new Uint8Array(width * height * 4);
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
  return { width, height, data };
}

function fillRect(
  image: DecodedImage,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rgb: RGB,
): void {
  for (let y = Math.max(0, y0); y < Math.min(image.height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(image.width, x1); x++) {
      const offset = (y * image.width + x) * 4;
      image.data[offset] = rgb[0];
      image.data[offset + 1] = rgb[1];
      image.data[offset + 2] = rgb[2];
      image.data[offset + 3] = 255;
    }
  }
}

const fireEvidence = (dets: RawDetection[]): RawDetection[] =>
  dets.filter((d) => d.model === 'heuristic' && d.label === 'fire');
const smokeEvidence = (dets: RawDetection[]): RawDetection[] =>
  dets.filter((d) => d.model === 'heuristic' && d.label === 'smoke');

/* ------------------------------------------------------------------ */
/* 场景级：火焰 / 烟雾                                                 */
/* ------------------------------------------------------------------ */

const SCENE_W = 320;
const SCENE_H = 240;

function darkBackground(): DecodedImage {
  return makeImage(SCENE_W, SCENE_H, () => [12, 14, 22]);
}

/** 火焰图：暖色色块；variant 在暗橙与亮黄之间变化（模拟闪烁）。 */
function fireImage(variant: 'A' | 'B', offsetX = 0): DecodedImage {
  const image = darkBackground();
  fillRect(image, 100 + offsetX, 70, 200 + offsetX, 150, variant === 'A' ? [255, 120, 20] : [255, 210, 50]);
  return image;
}

function fireFrame(variant: 'A' | 'B', now: number, offsetX = 0): ExtendedHeuristicInput {
  return {
    image: fireImage(variant, offsetX),
    detections: [],
    poses: [],
    enabledExtendedRules: ['fire'] as ExtendedRuleKey[],
    now,
  };
}

/** 烟雾图：深色背景上的灰白低饱和色块；offset 模拟漂移。 */
function smokeImage(offsetX: number, size = 80): DecodedImage {
  const image = makeImage(SCENE_W, SCENE_H, () => [26, 28, 34]);
  fillRect(image, 80 + offsetX, 80, 80 + offsetX + size, 140, [180, 180, 176]);
  return image;
}

describe('场景启发式：火焰', () => {
  it('暖色区域 + 帧间闪烁越过标准门限；静态暖色不越过', () => {
    const heuristics = new ExtendedHeuristics();
    // 首帧无历史：闪烁分量为 0，只余暖色强度 → 低于 high 档 0.45 门限。
    const first = heuristics.analyze(fireFrame('A', 0));
    const firstFire = fireEvidence(first);
    expect(firstFire).toHaveLength(1);
    expect(firstFire[0].score).toBeLessThan(0.45);
    expect(firstFire[0].box.w).toBeGreaterThan(0);
    expect(firstFire[0].box.h).toBeGreaterThan(0);

    // 下一帧亮度变化（A→B）：闪烁分量高 → 越过 standard 0.55。
    const second = heuristics.analyze(fireFrame('B', 1000));
    const secondFire = fireEvidence(second);
    expect(secondFire).toHaveLength(1);
    expect(secondFire[0].score).toBeGreaterThanOrEqual(0.55);
    expect(secondFire[0].label).toBe('fire');

    // 继续变化仍高；随后连续静态帧闪烁归零 → 回落到门限以下。
    expect(fireEvidence(heuristics.analyze(fireFrame('A', 2000)))[0].score).toBeGreaterThanOrEqual(0.55);
    heuristics.analyze(fireFrame('A', 3000));
    const staticFire = fireEvidence(heuristics.analyze(fireFrame('A', 4000)));
    expect(staticFire).toHaveLength(1);
    expect(staticFire[0].score).toBeLessThan(0.45);

    // 全新状态：同一张静态暖色图连续多帧都不会越过门限。
    const staticOnly = new ExtendedHeuristics();
    for (const now of [0, 500, 1000, 1500, 2000]) {
      const dets = fireEvidence(staticOnly.analyze(fireFrame('A', now)));
      expect(dets).toHaveLength(1);
      expect(dets[0].score).toBeLessThan(0.45);
    }
  });

  it('人员框覆盖的暖色区域被排除（反光背心等不参与火焰候选）', () => {
    const heuristics = new ExtendedHeuristics();
    const personBox: NormalizedBox = { x: 0.25, y: 0.2, w: 0.5, h: 0.6 };
    const frame = fireFrame('A', 0);
    frame.detections = [{ model: 'coco', label: 'person', score: 0.9, box: personBox }];
    const out = heuristics.analyze(frame);
    expect(fireEvidence(out)).toHaveLength(0);

    // 同一位置没有人员框时会产生火焰候选。
    const noPerson = new ExtendedHeuristics();
    expect(fireEvidence(noPerson.analyze(fireFrame('A', 0)))).toHaveLength(1);
  });

  it('未启用 fire 不计算；启用后历史独立；关闭规则会清空时序历史', () => {
    const heuristics = new ExtendedHeuristics();
    // 未启用：不产生任何启发式结果。
    const disabled = fireFrame('A', 0);
    disabled.enabledExtendedRules = [];
    expect(heuristics.analyze(disabled)).toHaveLength(0);

    // 启用 fire 两帧建立历史。
    heuristics.analyze(fireFrame('A', 1000));
    expect(fireEvidence(heuristics.analyze(fireFrame('B', 2000)))[0].score).toBeGreaterThanOrEqual(0.55);

    // 中间一帧关闭 fire：不产生证据且清空历史。
    const off = fireFrame('A', 2500);
    off.enabledExtendedRules = [];
    expect(heuristics.analyze(off)).toHaveLength(0);

    // 重新启用后首帧无历史 → 低分（不会沿用旧帧）。
    const reenabled = fireEvidence(heuristics.analyze(fireFrame('B', 3000)));
    expect(reenabled).toHaveLength(1);
    expect(reenabled[0].score).toBeLessThan(0.45);
  });

  it('reset 支持全部与按规则选择性重置；帧间隔过长不沿用旧历史', () => {
    const heuristics = new ExtendedHeuristics();
    heuristics.analyze(fireFrame('A', 0));
    expect(fireEvidence(heuristics.analyze(fireFrame('B', 1000)))[0].score).toBeGreaterThanOrEqual(0.55);

    // 只重置 smoke：fire 历史保留 → 下一帧 A（与上一帧 B 不同）仍高分。
    heuristics.reset(['smoke']);
    expect(fireEvidence(heuristics.analyze(fireFrame('A', 2000)))[0].score).toBeGreaterThanOrEqual(0.55);

    // 只重置 fire：历史清空 → 下一帧无历史，低分。
    heuristics.reset(['fire']);
    expect(fireEvidence(heuristics.analyze(fireFrame('A', 3000)))[0].score).toBeLessThan(0.45);

    // 全部重置。
    heuristics.analyze(fireFrame('A', 4000));
    expect(fireEvidence(heuristics.analyze(fireFrame('B', 5000)))[0].score).toBeGreaterThanOrEqual(0.55);
    heuristics.reset();
    expect(fireEvidence(heuristics.analyze(fireFrame('A', 6000)))[0].score).toBeLessThan(0.45);

    // 帧间隔超过历史有效期（2500ms）：不比较闪烁。
    const gapped = new ExtendedHeuristics();
    gapped.analyze(fireFrame('A', 0));
    const afterGap = fireEvidence(gapped.analyze(fireFrame('B', 10000)));
    expect(afterGap).toHaveLength(1);
    expect(afterGap[0].score).toBeLessThan(0.45);
  });
});

describe('场景启发式：烟雾', () => {
  it('低饱和低纹理区域 + 帧间漂移越过标准门限；静态灰色不越过', () => {
    const heuristics = new ExtendedHeuristics();
    // 空背景帧建立初始历史（无烟雾候选）。
    const empty = heuristics.analyze({
      image: darkBackground(),
      detections: [],
      poses: [],
      enabledExtendedRules: ['smoke'],
      now: 0,
    });
    expect(smokeEvidence(empty)).toHaveLength(0);

    // 首帧出现烟雾：无漂移历史，仅强度 → 低于门限。
    const first = smokeEvidence(
      heuristics.analyze({
        image: smokeImage(0),
        detections: [],
        poses: [],
        enabledExtendedRules: ['smoke'],
        now: 1000,
      }),
    );
    expect(first).toHaveLength(1);
    expect(first[0].score).toBeLessThan(0.55);

    // 漂移 + 形状变化：越过 standard 0.55。
    const moving = smokeEvidence(
      heuristics.analyze({
        image: smokeImage(20),
        detections: [],
        poses: [],
        enabledExtendedRules: ['smoke'],
        now: 2000,
      }),
    );
    expect(moving).toHaveLength(1);
    expect(moving[0].label).toBe('smoke');
    expect(moving[0].score).toBeGreaterThanOrEqual(0.55);

    // 静止不动：漂移归零 → 低分。
    const still = smokeEvidence(
      heuristics.analyze({
        image: smokeImage(20),
        detections: [],
        poses: [],
        enabledExtendedRules: ['smoke'],
        now: 3000,
      }),
    );
    expect(still).toHaveLength(1);
    expect(still[0].score).toBeLessThan(0.45);
  });

  it('静态灰色区域（灰墙）连续多帧不越门限；人员/车辆框内区域被排除', () => {
    const heuristics = new ExtendedHeuristics();
    for (const now of [0, 500, 1000, 1500, 2000]) {
      const dets = smokeEvidence(
        heuristics.analyze({
          image: smokeImage(0),
          detections: [],
          poses: [],
          enabledExtendedRules: ['smoke'],
          now,
        }),
      );
      // 首次出现/静态时可能输出低分候选，但不得达到 high 档 0.45。
      for (const det of dets) expect(det.score).toBeLessThan(0.45);
    }

    const covered = new ExtendedHeuristics();
    const blob: NormalizedBox = { x: 0.2, y: 0.25, w: 0.4, h: 0.35 };
    const detections: RawDetection[] = [
      { model: 'coco', label: 'truck', score: 0.9, box: blob },
    ];
    const out = covered.analyze({
      image: smokeImage(0),
      detections,
      poses: [],
      enabledExtendedRules: ['smoke'],
      now: 0,
    });
    expect(smokeEvidence(out)).toHaveLength(0);
  });

  it('只启用 fire 时不计算烟雾证据；只启用 smoke 时不计算火焰证据', () => {
    const fireOnly = new ExtendedHeuristics();
    const smokeImg = smokeImage(0);
    const out = fireOnly.analyze({
      image: smokeImg,
      detections: [],
      poses: [],
      enabledExtendedRules: ['fire'],
      now: 0,
    });
    expect(smokeEvidence(out)).toHaveLength(0);

    const smokeOnly = new ExtendedHeuristics();
    const out2 = smokeOnly.analyze({
      image: fireImage('A'),
      detections: [],
      poses: [],
      enabledExtendedRules: ['smoke'],
      now: 0,
    });
    expect(fireEvidence(out2)).toHaveLength(0);
  });
});

describe('场景启发式阈值与网格', () => {
  it('阈值快照保守：火焰需要闪烁、烟雾需要漂移；网格最长边不超过 64', () => {
    expect(SCENE_HEURISTIC_THRESHOLDS.fire.minCells).toBeGreaterThanOrEqual(3);
    expect(SCENE_HEURISTIC_THRESHOLDS.fire.fullFraction).toBeLessThanOrEqual(0.1);
    expect(SCENE_HEURISTIC_THRESHOLDS.smoke.minCells).toBeGreaterThanOrEqual(8);
    expect(SCENE_HEURISTIC_THRESHOLDS.smoke.fullFraction).toBeLessThanOrEqual(0.1);
    expect(SCENE_HEURISTIC_THRESHOLDS.maxGridDim).toBe(64);
    for (const [width, height] of [
      [320, 240],
      [640, 480],
      [960, 641],
      [1920, 1080],
    ]) {
      const { cols, rows } = heuristicGridSize({ width, height });
      expect(Math.max(cols, rows)).toBeLessThanOrEqual(SCENE_HEURISTIC_THRESHOLDS.maxGridDim);
      expect(cols).toBeGreaterThan(0);
      expect(rows).toBeGreaterThan(0);
    }
  });
});

/* ------------------------------------------------------------------ */
/* 人员级：护目镜 / 手套 / 口罩                                        */
/* ------------------------------------------------------------------ */

const PPE_W = 640;
const PPE_H = 480;
/** 人物框：像素 (200..420, 50..430) → 归一化。 */
const PERSON_BOX: NormalizedBox = {
  x: 200 / PPE_W,
  y: 50 / PPE_H,
  w: 220 / PPE_W,
  h: 380 / PPE_H,
};

type KeypointOverrides = Partial<Record<number, Keypoint>>;

function kp(px: number, py: number, score = 0.9): Keypoint {
  return { x: px / PPE_W, y: py / PPE_H, score };
}

function ppeKeypoints(overrides: KeypointOverrides = {}): Keypoint[] {
  const points: Keypoint[] = Array.from({ length: 17 }, () => kp(310, 250, 0));
  // 0 nose, 1/2 eyes, 3/4 ears
  points[0] = kp(320, 112);
  points[1] = kp(305, 92);
  points[2] = kp(335, 92);
  points[3] = kp(286, 92);
  points[4] = kp(354, 92);
  // shoulders / elbows / wrists
  points[5] = kp(280, 160);
  points[6] = kp(360, 160);
  points[7] = kp(265, 240);
  points[8] = kp(375, 240);
  points[9] = kp(258, 300);
  points[10] = kp(382, 300);
  // hips / knees / ankles
  points[11] = kp(300, 300);
  points[12] = kp(340, 300);
  points[13] = kp(300, 380);
  points[14] = kp(340, 380);
  points[15] = kp(300, 430);
  points[16] = kp(340, 430);
  for (const [index, point] of Object.entries(overrides)) {
    if (point) points[Number(index)] = point;
  }
  return points;
}

function ppePose(overrides: KeypointOverrides = {}, box: NormalizedBox = PERSON_BOX): RawPose {
  return { score: 0.9, box, keypoints: ppeKeypoints(overrides) };
}

const SKIN: RGB = [200, 150, 120];
const BACKGROUND: RGB = [100, 110, 120];
const GOGGLES: RGB = [20, 20, 25];
const MASK: RGB = [230, 235, 240];
const GLOVE_BLUE: RGB = [30, 60, 160];

/** 裸脸 + 裸手（纯肤色）的 640×480 图。 */
function barePpeImage(): DecodedImage {
  const image = makeImage(PPE_W, PPE_H, () => BACKGROUND);
  // 面部肤色（覆盖眼带与下半脸区域）
  fillRect(image, 280, 80, 360, 150, SKIN);
  // 双手肤色（覆盖由腕/肘推导出的手部区域：腕部前下方，约 y 300..344）
  fillRect(image, 228, 300, 284, 344, SKIN);
  fillRect(image, 356, 300, 412, 344, SKIN);
  return image;
}

/** 佩戴护目镜/口罩/手套的图。 */
function equippedPpeImage(): DecodedImage {
  const image = barePpeImage();
  fillRect(image, 288, 82, 352, 108, GOGGLES);
  fillRect(image, 296, 106, 344, 142, MASK);
  fillRect(image, 228, 300, 284, 344, GLOVE_BLUE);
  fillRect(image, 356, 300, 412, 344, GLOVE_BLUE);
  return image;
}

const labelsOf = (dets: RawDetection[]): string[] => dets.map((d) => d.label).sort();

describe('人员级 PPE 启发式：护目镜/手套/口罩', () => {
  it('纯肤色面部与手部 → 负向证据（缺护目镜/口罩/手套信度高）', () => {
    const dets = analyzePpeHeuristics(barePpeImage(), [ppePose()], ['goggles', 'gloves', 'mask']);
    expect(labelsOf(dets)).toEqual(['noglove', 'nogoggles', 'nomask']);
    for (const det of dets) {
      expect(det.model).toBe('heuristic');
      expect(det.score).toBeGreaterThanOrEqual(0.55);
      expect(det.score).toBeLessThanOrEqual(1);
      expect(det.box.w).toBeGreaterThan(0);
      expect(det.box.h).toBeGreaterThan(0);
    }
  });

  it('深色护目镜/白色口罩/蓝色手套 → 正向证据', () => {
    const dets = analyzePpeHeuristics(equippedPpeImage(), [ppePose()], ['goggles', 'gloves', 'mask']);
    expect(labelsOf(dets)).toEqual(['glove', 'goggles', 'mask']);
    for (const det of dets) {
      expect(det.score).toBeGreaterThanOrEqual(0.55);
      expect(det.score).toBeLessThanOrEqual(1);
    }
    // 证据框应落在人物框内（眼带在框上半部、手在腕部附近）。
    for (const det of dets) {
      expect(det.box.x).toBeGreaterThanOrEqual(PERSON_BOX.x - 0.08);
      expect(det.box.y).toBeGreaterThanOrEqual(PERSON_BOX.y - 0.08);
    }
  });

  it('仅启用部分规则时只输出对应证据；未启用任何规则返回空', () => {
    const onlyGoggles = analyzePpeHeuristics(equippedPpeImage(), [ppePose()], ['goggles']);
    expect(labelsOf(onlyGoggles)).toEqual(['goggles']);
    const onlyGloves = analyzePpeHeuristics(equippedPpeImage(), [ppePose()], ['gloves']);
    expect(labelsOf(onlyGloves)).toEqual(['glove']);
    const onlyMask = analyzePpeHeuristics(equippedPpeImage(), [ppePose()], ['mask']);
    expect(labelsOf(onlyMask)).toEqual(['mask']);
    expect(analyzePpeHeuristics(equippedPpeImage(), [ppePose()], [])).toEqual([]);
    expect(analyzePpeHeuristics(equippedPpeImage(), [ppePose()], ['fire', 'smoke', 'occupancy', 'vehicle'])).toEqual([]);
  });

  it('人物过小（框高 < 10% 画面）或面部过小（< 10 像素宽）不输出面部证据', () => {
    const tinyBox: NormalizedBox = { x: 0.3, y: 0.4, w: 0.1, h: 0.08 };
    expect(analyzePpeHeuristics(barePpeImage(), [ppePose({}, tinyBox)], ['goggles', 'gloves', 'mask'])).toEqual([]);

    // 双耳/双眼距离缩小到 < 10px 面部宽度：无法定位眼带/下半脸（双手仍可判断）。
    const tinyFace = ppeKeypoints({
      0: kp(320, 112),
      1: kp(318, 100),
      2: kp(322, 100),
      3: kp(315, 100),
      4: kp(325, 100),
    });
    const dets = analyzePpeHeuristics(barePpeImage(), [{ ...ppePose(), keypoints: tinyFace }], [
      'goggles',
      'gloves',
      'mask',
    ]);
    expect(labelsOf(dets)).toEqual(['noglove']);
  });

  it('关键点不可见（低置信）时不输出对应证据；鼻子不可见时不输出口罩证据', () => {
    // 眼/耳/鼻都不可见 → 无面部证据；腕部仍可见 → 仅手部证据。
    const noFace = analyzePpeHeuristics(
      barePpeImage(),
      [ppePose({ 0: kp(320, 112, 0.1), 1: kp(305, 92, 0.1), 2: kp(335, 92, 0.1), 3: kp(286, 92, 0.1), 4: kp(354, 92, 0.1) })],
      ['goggles', 'gloves', 'mask'],
    );
    expect(labelsOf(noFace)).toEqual(['noglove']);

    // 仅鼻子不可见：眼/耳可见 → 护目镜证据；口罩不输出；手部照常。
    const noNose = analyzePpeHeuristics(barePpeImage(), [ppePose({ 0: kp(320, 112, 0.1) })], [
      'goggles',
      'gloves',
      'mask',
    ]);
    expect(labelsOf(noNose)).toEqual(['noglove', 'nogoggles']);

    // 腕部也不可见 → 空。
    const nothingVisible = analyzePpeHeuristics(
      barePpeImage(),
      [
        ppePose({
          0: kp(320, 112, 0.1),
          1: kp(305, 92, 0.1),
          2: kp(335, 92, 0.1),
          3: kp(286, 92, 0.1),
          4: kp(354, 92, 0.1),
          9: kp(258, 300, 0.1),
          10: kp(382, 300, 0.1),
        }),
      ],
      ['goggles', 'gloves', 'mask'],
    );
    expect(nothingVisible).toEqual([]);
  });

  it('一只手戴手套、另一只手裸露 → 按缺失上报（安全优先）', () => {
    const image = barePpeImage();
    fillRect(image, 228, 300, 284, 344, GLOVE_BLUE);
    const dets = analyzePpeHeuristics(image, [ppePose()], ['gloves']);
    expect(labelsOf(dets)).toEqual(['noglove']);
    expect(dets[0].score).toBeGreaterThanOrEqual(0.55);
  });

  it('无姿态（lite 档）不产生任何人员 PPE 证据', () => {
    expect(analyzePpeHeuristics(equippedPpeImage(), [], ['goggles', 'gloves', 'mask'])).toEqual([]);
  });

  it('阈值快照：兜底最小人物高度 0.15、覆盖率门限合理', () => {
    expect(HEURISTIC_THRESHOLDS.ppeMinPersonHeight).toBe(0.15);
    expect(HEURISTIC_THRESHOLDS.kpMin).toBe(0.35);
    expect(HEURISTIC_THRESHOLDS.minFaceWidthPx).toBeGreaterThanOrEqual(10);
    expect(HEURISTIC_THRESHOLDS.coveragePositive).toBeGreaterThan(HEURISTIC_THRESHOLDS.coverageNegative);
    expect(HEURISTIC_THRESHOLDS.coveragePositive).toBeLessThanOrEqual(0.7);
    expect(HEURISTIC_THRESHOLDS.coverageNegative).toBeGreaterThanOrEqual(0.25);
  });
});
