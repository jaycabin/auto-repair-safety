/**
 * 视觉后处理单元测试（不加载 ONNX 模型）：
 * JPEG 解码、letterbox、NMS、YOLO detect/pose 解析、类别映射与归一化坐标。
 * 推理冒烟测试见 tests/vision-inference.test.ts（真实 ONNX 模型）。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { NormalizedBox } from '../src/shared/types';
import {
  COCO_BUS_CLASS_ID,
  COCO_CAR_CLASS_ID,
  COCO_CELL_PHONE_CLASS_ID,
  COCO_CLASS_NAMES,
  COCO_KEPT_CLASS_IDS,
  COCO_MOTORCYCLE_CLASS_ID,
  COCO_PERSON_CLASS_ID,
  COCO_TRUCK_CLASS_ID,
  COCO_VEHICLE_CLASS_IDS,
  COCO_VEHICLE_LABELS,
  CONFIDENCE_THRESHOLD,
  KEYPOINT_COUNT,
  NMS_IOU_THRESHOLD,
  PPE_CLASS_NAMES,
  boxIoU,
  decodeJpeg,
  letterbox,
  nms,
  parseDetectOutput,
  parsePoseOutput,
  type DecodedImage,
  type LetterboxInfo,
  type LetterboxResult,
  type ModelBox,
  type ModelOutput,
  type NmsCandidate,
} from '../src/vision/yolo';

const SAMPLE_PATH = new URL('./fixtures/sample-ppe.jpg', import.meta.url);

/**
 * 1280×720 原图经 letterbox 到 640 后的几何信息：
 * scale=0.5 → 640×360，上下各 pad 140。所有解析测试以此为基准。
 */
const HD_TRANSFORM: LetterboxInfo = {
  size: 640,
  scale: 0.5,
  scaleX: 0.5,
  scaleY: 0.5,
  padX: 0,
  padY: 140,
  resizedWidth: 640,
  resizedHeight: 360,
  imageWidth: 1280,
  imageHeight: 720,
};

/** 模型空间的框 A：320×320 居中，100×200 → 归一化后为 (540..740, 160..560) 像素。 */
const BOX_A: ModelBox = { cx: 320, cy: 320, w: 100, h: 200 };
/** 模型空间的框 B：100×300 居中，60×120 → 归一化后为 (140..260, 200..440) 像素。 */
const BOX_B: ModelBox = { cx: 100, cy: 300, w: 60, h: 120 };

const EXPECTED_A = { x: 540 / 1280, y: 160 / 720, w: 200 / 1280, h: 400 / 720 };
const EXPECTED_B = { x: 140 / 1280, y: 200 / 720, w: 120 / 1280, h: 240 / 720 };

type RGB = [number, number, number];

function makeImage(
  width: number,
  height: number,
  pixel: (x: number, y: number) => RGB,
): DecodedImage {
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

function solidImage(width: number, height: number, rgb: RGB): DecodedImage {
  return makeImage(width, height, () => rgb);
}

function pixelAt(result: LetterboxResult, x: number, y: number, channel: 0 | 1 | 2): number {
  return result.tensor[channel * result.size * result.size + y * result.size + x];
}

function expectNormalizedBox(
  box: NormalizedBox,
  expected?: { x: number; y: number; w: number; h: number },
): void {
  for (const value of [box.x, box.y, box.w, box.h]) {
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(1);
  }
  expect(box.w).toBeGreaterThan(0);
  expect(box.h).toBeGreaterThan(0);
  expect(box.x + box.w).toBeLessThanOrEqual(1 + 1e-9);
  expect(box.y + box.h).toBeLessThanOrEqual(1 + 1e-9);
  if (expected) {
    expect(box.x).toBeCloseTo(expected.x, 9);
    expect(box.y).toBeCloseTo(expected.y, 9);
    expect(box.w).toBeCloseTo(expected.w, 9);
    expect(box.h).toBeCloseTo(expected.h, 9);
  }
}

interface DetectEntry {
  anchor: number;
  classId: number;
  score: number;
  box?: ModelBox;
}

type Layout = 'channels-first' | 'anchors-first';

/** 由 (anchor, classId, score, box) 条目合成 YOLO detect 输出张量。 */
function buildDetectOutput(
  channels: number,
  anchors: number,
  entries: readonly DetectEntry[],
  layout: Layout = 'channels-first',
): ModelOutput {
  const data = new Float32Array(channels * anchors);
  const put = (channel: number, anchor: number, value: number): void => {
    const index =
      layout === 'channels-first' ? channel * anchors + anchor : anchor * channels + channel;
    data[index] = value;
  };
  for (const entry of entries) {
    put(4 + entry.classId, entry.anchor, entry.score);
    if (entry.box) {
      put(0, entry.anchor, entry.box.cx);
      put(1, entry.anchor, entry.box.cy);
      put(2, entry.anchor, entry.box.w);
      put(3, entry.anchor, entry.box.h);
    }
  }
  return {
    dims: layout === 'channels-first' ? [1, channels, anchors] : [1, anchors, channels],
    data,
  };
}

interface PoseEntry {
  anchor: number;
  score: number;
  box: ModelBox;
  /** 稀疏关键点：[x, y, score]（模型空间），未给出的为 0。 */
  keypoints?: ReadonlyArray<readonly [number, number, number]>;
}

function buildPoseOutput(
  anchors: number,
  entries: readonly PoseEntry[],
  layout: Layout = 'channels-first',
): ModelOutput {
  const channels = 4 + 1 + KEYPOINT_COUNT * 3;
  const data = new Float32Array(channels * anchors);
  const put = (channel: number, anchor: number, value: number): void => {
    const index =
      layout === 'channels-first' ? channel * anchors + anchor : anchor * channels + channel;
    data[index] = value;
  };
  for (const entry of entries) {
    put(0, entry.anchor, entry.box.cx);
    put(1, entry.anchor, entry.box.cy);
    put(2, entry.anchor, entry.box.w);
    put(3, entry.anchor, entry.box.h);
    put(4, entry.anchor, entry.score);
    if (entry.keypoints) {
      for (let k = 0; k < entry.keypoints.length && k < KEYPOINT_COUNT; k++) {
        const [x, y, score] = entry.keypoints[k];
        put(5 + k * 3, entry.anchor, x);
        put(5 + k * 3 + 1, entry.anchor, y);
        put(5 + k * 3 + 2, entry.anchor, score);
      }
    }
  }
  return {
    dims: layout === 'channels-first' ? [1, channels, anchors] : [1, anchors, channels],
    data,
  };
}

describe('类别映射与阈值常量', () => {
  it('COCO 80 类：person=0、cell phone=67、车辆 car/motorcycle/bus/truck 保留（bicycle 不保留）', () => {
    expect(COCO_CLASS_NAMES).toHaveLength(80);
    expect(COCO_CLASS_NAMES[COCO_PERSON_CLASS_ID]).toBe('person');
    expect(COCO_CLASS_NAMES[COCO_CELL_PHONE_CLASS_ID]).toBe('cell phone');
    expect(COCO_CLASS_NAMES[COCO_CAR_CLASS_ID]).toBe('car');
    expect(COCO_CLASS_NAMES[COCO_MOTORCYCLE_CLASS_ID]).toBe('motorcycle');
    expect(COCO_CLASS_NAMES[COCO_BUS_CLASS_ID]).toBe('bus');
    expect(COCO_CLASS_NAMES[COCO_TRUCK_CLASS_ID]).toBe('truck');
    expect(COCO_VEHICLE_CLASS_IDS).toEqual([2, 3, 5, 7]);
    expect(COCO_VEHICLE_LABELS).toEqual(['car', 'motorcycle', 'bus', 'truck']);
    expect(COCO_KEPT_CLASS_IDS).toEqual([0, 2, 3, 5, 7, 67]);
    // bicycle(1) 暂不保留；suitcase(28) 仍作为非保留类对照。
    expect(COCO_KEPT_CLASS_IDS).not.toContain(1);
    expect(COCO_CLASS_NAMES[28]).toBe('suitcase');
  });

  it('PPE 类序与 ONNX 元数据一致：hat, nohat, novest, person, vest', () => {
    expect(PPE_CLASS_NAMES).toEqual(['hat', 'nohat', 'novest', 'person', 'vest']);
  });

  it('默认阈值：置信度 0.15、NMS IoU 0.45、17 个关键点', () => {
    expect(CONFIDENCE_THRESHOLD).toBe(0.15);
    expect(NMS_IOU_THRESHOLD).toBe(0.45);
    expect(KEYPOINT_COUNT).toBe(17);
  });
});

describe('decodeJpeg', () => {
  it('把样例 JPEG 解码为 RGBA 像素', () => {
    const bytes = readFileSync(SAMPLE_PATH);
    const image = decodeJpeg(bytes);
    expect(image.width).toBe(960);
    expect(image.height).toBe(641);
    expect(image.data).toHaveLength(960 * 641 * 4);
    expect(image.data[3]).toBe(255);
    // 不是全黑/全透明：抽样求和应大于 0。
    let sum = 0;
    for (let i = 0; i < image.data.length; i += 4 * 997) sum += image.data[i];
    expect(sum).toBeGreaterThan(0);
  });

  it('非法或空 JPEG 抛出带上下文的错误', () => {
    expect(() => decodeJpeg(new Uint8Array([1, 2, 3, 4]))).toThrow(/Failed to decode JPEG/);
    expect(() => decodeJpeg(new Uint8Array(0))).toThrow(/Failed to decode JPEG/);
    expect(() => decodeJpeg(Buffer.from('not a jpeg'))).toThrow(/Failed to decode JPEG/);
  });
});

describe('letterbox', () => {
  it('640×480 → 上下各 pad 80，填充 114 灰，RGB 平面顺序正确', () => {
    const result = letterbox(solidImage(640, 480, [200, 100, 50]));
    expect(result.size).toBe(640);
    expect(result.scale).toBe(1);
    expect(result.scaleX).toBe(1);
    expect(result.scaleY).toBe(1);
    expect(result.resizedWidth).toBe(640);
    expect(result.resizedHeight).toBe(480);
    expect(result.padX).toBe(0);
    expect(result.padY).toBe(80);
    expect(result.imageWidth).toBe(640);
    expect(result.imageHeight).toBe(480);
    expect(result.tensor).toHaveLength(3 * 640 * 640);

    // 顶部 padding。
    for (const channel of [0, 1, 2] as const) {
      expect(pixelAt(result, 320, 0, channel)).toBeCloseTo(114 / 255, 6);
      expect(pixelAt(result, 320, 79, channel)).toBeCloseTo(114 / 255, 6);
      expect(pixelAt(result, 320, 560, channel)).toBeCloseTo(114 / 255, 6);
      expect(pixelAt(result, 0, 639, channel)).toBeCloseTo(114 / 255, 6);
    }

    // 内容区：[80, 559] 行。通道 0/1/2 = R/G/B。
    expect(pixelAt(result, 320, 80, 0)).toBeCloseTo(200 / 255, 6);
    expect(pixelAt(result, 320, 80, 1)).toBeCloseTo(100 / 255, 6);
    expect(pixelAt(result, 320, 80, 2)).toBeCloseTo(50 / 255, 6);
    expect(pixelAt(result, 0, 300, 0)).toBeCloseTo(200 / 255, 6);
    expect(pixelAt(result, 639, 559, 0)).toBeCloseTo(200 / 255, 6);
  });

  it('480×640 → 左右各 pad 80，内容居中', () => {
    const result = letterbox(solidImage(480, 640, [10, 20, 30]));
    expect(result.scale).toBe(1);
    expect(result.resizedWidth).toBe(480);
    expect(result.resizedHeight).toBe(640);
    expect(result.padX).toBe(80);
    expect(result.padY).toBe(0);
    expect(pixelAt(result, 79, 320, 0)).toBeCloseTo(114 / 255, 6);
    expect(pixelAt(result, 80, 320, 0)).toBeCloseTo(10 / 255, 6);
    expect(pixelAt(result, 559, 320, 1)).toBeCloseTo(20 / 255, 6);
    expect(pixelAt(result, 560, 320, 1)).toBeCloseTo(114 / 255, 6);
    expect(pixelAt(result, 320, 0, 2)).toBeCloseTo(30 / 255, 6);
    expect(pixelAt(result, 320, 639, 2)).toBeCloseTo(30 / 255, 6);
  });

  it('960×641 样例尺寸：缩放 2/3，内容 640×427，顶部 pad 106', () => {
    const result = letterbox(solidImage(960, 641, [10, 20, 30]));
    expect(result.scale).toBeCloseTo(2 / 3, 12);
    expect(result.resizedWidth).toBe(640);
    expect(result.resizedHeight).toBe(427);
    expect(result.padX).toBe(0);
    expect(result.padY).toBe(106);
    expect(result.scaleX).toBeCloseTo(640 / 960, 12);
    expect(result.scaleY).toBeCloseTo(427 / 641, 12);
    expect(pixelAt(result, 320, 105, 0)).toBeCloseTo(114 / 255, 6);
    expect(pixelAt(result, 320, 106, 0)).toBeCloseTo(10 / 255, 6);
    expect(pixelAt(result, 320, 532, 0)).toBeCloseTo(10 / 255, 6);
    expect(pixelAt(result, 320, 533, 0)).toBeCloseTo(114 / 255, 6);
    expect(pixelAt(result, 320, 639, 0)).toBeCloseTo(114 / 255, 6);
  });

  it('1280×720 的几何信息与解析测试基准一致（padY=140）', () => {
    const { tensor: _tensor, ...info } = letterbox(solidImage(1280, 720, [0, 0, 0]));
    expect(info).toEqual(HD_TRANSFORM);
  });

  it('使用双线性缩放而不是最近邻', () => {
    // 320×320 四象限纯色 → 640×640（无 padding）。
    const image = makeImage(320, 320, (x, y) => {
      if (y < 160) return x < 160 ? [255, 0, 0] : [0, 255, 0];
      return x < 160 ? [0, 0, 255] : [255, 255, 255];
    });
    const result = letterbox(image);
    expect(result.padX).toBe(0);
    expect(result.padY).toBe(0);
    expect(result.resizedWidth).toBe(640);
    expect(result.resizedHeight).toBe(640);

    // 四个象限中心保持纯色。
    expect(pixelAt(result, 80, 80, 0)).toBeCloseTo(1, 5);
    expect(pixelAt(result, 80, 80, 1)).toBeCloseTo(0, 5);
    expect(pixelAt(result, 80, 80, 2)).toBeCloseTo(0, 5);
    expect(pixelAt(result, 560, 80, 0)).toBeCloseTo(0, 5);
    expect(pixelAt(result, 560, 80, 1)).toBeCloseTo(1, 5);
    expect(pixelAt(result, 80, 560, 2)).toBeCloseTo(1, 5);
    expect(pixelAt(result, 560, 560, 0)).toBeCloseTo(1, 5);
    expect(pixelAt(result, 560, 560, 1)).toBeCloseTo(1, 5);
    expect(pixelAt(result, 560, 560, 2)).toBeCloseTo(1, 5);

    // 边界 x=320 处：srcX=159.75 → 0.25*红 + 0.75*绿。最近邻会得到纯绿。
    expect(pixelAt(result, 320, 80, 0)).toBeCloseTo(0.25, 5);
    expect(pixelAt(result, 320, 80, 1)).toBeCloseTo(0.75, 5);
    expect(pixelAt(result, 320, 80, 2)).toBeCloseTo(0, 5);
  });

  it('非法尺寸抛错', () => {
    expect(() => letterbox({ width: 0, height: 10, data: new Uint8Array(0) })).toThrow(
      /Invalid decoded image/,
    );
    expect(() => letterbox(solidImage(10, 10, [0, 0, 0]), 0)).toThrow(/Invalid letterbox size/);
  });
});

describe('NMS 与 IoU', () => {
  // a/b 同类高度重叠；c 与 a 不同类；d/e 同类完全重合；f 与 a 轻度重叠（IoU≈0.176）。
  const candidates: Array<NmsCandidate & { name: string }> = [
    { name: 'a', classId: 0, score: 0.9, box: { cx: 100, cy: 100, w: 100, h: 100 } },
    { name: 'b', classId: 0, score: 0.8, box: { cx: 110, cy: 100, w: 100, h: 100 } },
    { name: 'c', classId: 1, score: 0.7, box: { cx: 100, cy: 100, w: 100, h: 100 } },
    { name: 'd', classId: 0, score: 0.6, box: { cx: 400, cy: 400, w: 100, h: 100 } },
    { name: 'e', classId: 0, score: 0.5, box: { cx: 400, cy: 400, w: 100, h: 100 } },
    { name: 'f', classId: 0, score: 0.3, box: { cx: 170, cy: 100, w: 100, h: 100 } },
  ];

  it('boxIoU 计算、对称性与退化情况', () => {
    const a: ModelBox = { cx: 100, cy: 100, w: 100, h: 100 };
    const b: ModelBox = { cx: 110, cy: 100, w: 100, h: 100 };
    expect(boxIoU(a, b)).toBeCloseTo(9000 / 11000, 10);
    expect(boxIoU(b, a)).toBeCloseTo(9000 / 11000, 10);
    expect(boxIoU(a, { cx: 400, cy: 400, w: 100, h: 100 })).toBe(0);
    expect(boxIoU(a, { cx: 100, cy: 100, w: 0, h: 100 })).toBe(0);
    expect(boxIoU(a, { cx: Number.NaN, cy: 100, w: 100, h: 100 })).toBe(0);
  });

  it('类别感知 NMS：同类抑制、异类保留、按 score 降序', () => {
    const kept = nms(candidates, NMS_IOU_THRESHOLD);
    expect(kept.map((candidate) => candidate.name)).toEqual(['a', 'c', 'd', 'f']);
    expect(kept.map((candidate) => candidate.score)).toEqual([0.9, 0.7, 0.6, 0.3]);
    // 不修改入参顺序。
    expect(candidates.map((candidate) => candidate.name)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('maxDetections 限制输出数量', () => {
    expect(nms(candidates, NMS_IOU_THRESHOLD, 2).map((candidate) => candidate.name)).toEqual([
      'a',
      'c',
    ]);
    expect(nms(candidates, NMS_IOU_THRESHOLD, 0)).toEqual([]);
  });

  it('IoU 阈值严格大于才抑制：放宽到 0.9 时 b 保留、e 仍被抑制', () => {
    const kept = nms(candidates, 0.9);
    expect(kept.map((candidate) => candidate.name)).toEqual(['a', 'b', 'c', 'd', 'f']);
  });
});

describe('parseDetectOutput（ppe 类序）', () => {
  it('解析框与类别、类别感知 NMS、过滤低分（0.149）', () => {
    const output = buildDetectOutput(9, 6, [
      { anchor: 0, classId: 3, score: 0.9, box: BOX_A }, // person
      { anchor: 1, classId: 0, score: 0.8, box: BOX_A }, // hat
      { anchor: 2, classId: 4, score: 0.7, box: BOX_A }, // vest
      { anchor: 3, classId: 3, score: 0.6, box: BOX_A }, // 与 anchor0 同类重叠 → 抑制
      { anchor: 4, classId: 3, score: 0.3, box: BOX_B }, // 远处的 person → 保留
      { anchor: 5, classId: 3, score: 0.149, box: { cx: 500, cy: 400, w: 80, h: 80 } }, // 低分
      { anchor: 5, classId: 0, score: 0.1, box: { cx: 500, cy: 400, w: 80, h: 80 } },
    ]);
    const detections = parseDetectOutput(output, {
      model: 'ppe',
      classNames: PPE_CLASS_NAMES,
      transform: HD_TRANSFORM,
    });

    expect(detections.map((detection) => detection.label)).toEqual([
      'person',
      'hat',
      'vest',
      'person',
    ]);
    expect(detections.map((detection) => detection.model)).toEqual(['ppe', 'ppe', 'ppe', 'ppe']);
    const scores = detections.map((detection) => detection.score);
    expect(scores[0]).toBeCloseTo(0.9, 6);
    expect(scores[1]).toBeCloseTo(0.8, 6);
    expect(scores[2]).toBeCloseTo(0.7, 6);
    expect(scores[3]).toBeCloseTo(0.3, 6);
    for (const detection of detections) {
      expect(detection.score).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
      expect(detection.score).toBeLessThanOrEqual(1);
    }
    expectNormalizedBox(detections[0].box, EXPECTED_A);
    expectNormalizedBox(detections[1].box, EXPECTED_A);
    expectNormalizedBox(detections[2].box, EXPECTED_A);
    expectNormalizedBox(detections[3].box, EXPECTED_B);
  });

  it('支持 anchors-last 布局 [1, A, C]', () => {
    const entries: DetectEntry[] = [
      { anchor: 0, classId: 3, score: 0.9, box: BOX_A },
      { anchor: 1, classId: 0, score: 0.8, box: BOX_B },
      { anchor: 1, classId: 4, score: 0.4, box: BOX_B }, // argmax 是 hat，不单独输出 vest
    ];
    const channelFirst = parseDetectOutput(buildDetectOutput(9, 2, entries), {
      model: 'ppe',
      classNames: PPE_CLASS_NAMES,
      transform: HD_TRANSFORM,
    });
    const anchorLast = parseDetectOutput(buildDetectOutput(9, 2, entries, 'anchors-first'), {
      model: 'ppe',
      classNames: PPE_CLASS_NAMES,
      transform: HD_TRANSFORM,
    });
    expect(anchorLast.map((detection) => detection.label)).toEqual(['person', 'hat']);
    expect(anchorLast.map((detection) => detection.label)).toEqual(
      channelFirst.map((detection) => detection.label),
    );
    expectNormalizedBox(anchorLast[0].box, EXPECTED_A);
    expectNormalizedBox(anchorLast[1].box, EXPECTED_B);
  });

  it('置信度下限 0.15 含等于；每个 anchor 只输出最高分类别', () => {
    const output = buildDetectOutput(9, 3, [
      { anchor: 0, classId: 0, score: 0.15, box: BOX_A }, // hat 恰好 0.15 → 保留
      { anchor: 0, classId: 3, score: 0.14, box: BOX_A },
      { anchor: 1, classId: 3, score: 0.149, box: BOX_B }, // person 0.149 → 丢弃
      { anchor: 2, classId: 4, score: 0.5, box: BOX_B }, // vest 为 argmax
      { anchor: 2, classId: 0, score: 0.49, box: BOX_B }, // 同一 anchor 的 hat 不单独输出
    ]);
    const detections = parseDetectOutput(output, {
      model: 'ppe',
      classNames: PPE_CLASS_NAMES,
      transform: HD_TRANSFORM,
    });
    expect(detections.map((detection) => detection.label)).toEqual(['vest', 'hat']);
    expect(detections[0].score).toBeCloseTo(0.5, 6);
    expect(detections[1].score).toBeCloseTo(0.15, 6);
  });

  it('框裁剪到画面内；完全在 padding / 画面外的框丢弃', () => {
    const output = buildDetectOutput(9, 4, [
      { anchor: 0, classId: 3, score: 0.9, box: { cx: 10, cy: 200, w: 100, h: 100 } }, // 左边越界
      { anchor: 1, classId: 3, score: 0.8, box: { cx: 320, cy: 30, w: 50, h: 40 } }, // 全在顶部 padding
      { anchor: 2, classId: 3, score: 0.7, box: { cx: 700, cy: 320, w: 100, h: 100 } }, // 全在右侧画面外
      { anchor: 3, classId: 3, score: 0.6, box: BOX_A }, // 正常
    ]);
    const detections = parseDetectOutput(output, {
      model: 'ppe',
      classNames: PPE_CLASS_NAMES,
      transform: HD_TRANSFORM,
    });
    expect(detections).toHaveLength(2);
    expect(detections[0].score).toBeCloseTo(0.9, 6);
    // 模型框 cx=10±50 → 原图 x=-80..120 → 裁剪为 0..120；y=150..250 → 原图 20..220。
    expectNormalizedBox(detections[0].box, {
      x: 0,
      y: 20 / 720,
      w: 120 / 1280,
      h: 200 / 720,
    });
    expectNormalizedBox(detections[1].box, EXPECTED_A);
  });

  it('输出全 0 时返回空数组', () => {
    const detections = parseDetectOutput(buildDetectOutput(9, 2, []), {
      model: 'ppe',
      classNames: PPE_CLASS_NAMES,
      transform: HD_TRANSFORM,
    });
    expect(detections).toEqual([]);
  });

  it('输出形状/通道数/数据长度不符时抛出明确错误', () => {
    expect(() =>
      parseDetectOutput(buildDetectOutput(84, 10, []), {
        model: 'ppe',
        classNames: PPE_CLASS_NAMES,
        transform: HD_TRANSFORM,
      }),
    ).toThrow(/9 channels/);

    const wrongBatch: ModelOutput = { dims: [2, 9, 10], data: new Float32Array(2 * 9 * 10) };
    expect(() =>
      parseDetectOutput(wrongBatch, {
        model: 'ppe',
        classNames: PPE_CLASS_NAMES,
        transform: HD_TRANSFORM,
      }),
    ).toThrow(/batch/);

    const shortData: ModelOutput = { dims: [1, 9, 10], data: new Float32Array(20) };
    expect(() =>
      parseDetectOutput(shortData, {
        model: 'ppe',
        classNames: PPE_CLASS_NAMES,
        transform: HD_TRANSFORM,
      }),
    ).toThrow(/output data/);

    const wrongRank: ModelOutput = { dims: [1, 1, 9, 10], data: new Float32Array(90) };
    expect(() =>
      parseDetectOutput(wrongRank, {
        model: 'ppe',
        classNames: PPE_CLASS_NAMES,
        transform: HD_TRANSFORM,
      }),
    ).toThrow(/rank/);
  });
});

describe('parseDetectOutput（coco 保留 person / cell phone / 车辆）', () => {
  it('非保留类即使分数更高也只按 argmax 处理；person、cell phone 与车辆保留', () => {
    const output = buildDetectOutput(84, 6, [
      { anchor: 0, classId: 0, score: 0.9, box: BOX_A }, // person
      {
        anchor: 1,
        classId: 67,
        score: 0.8,
        box: { cx: 500, cy: 300, w: 80, h: 80 },
      }, // cell phone（同 anchor 的 person 0.7 被忽略）
      { anchor: 1, classId: 0, score: 0.7, box: { cx: 500, cy: 300, w: 80, h: 80 } },
      { anchor: 2, classId: 28, score: 0.9, box: { cx: 200, cy: 200, w: 100, h: 100 } }, // suitcase argmax
      { anchor: 2, classId: 0, score: 0.5, box: { cx: 200, cy: 200, w: 100, h: 100 } },
      { anchor: 3, classId: 2, score: 0.8, box: { cx: 300, cy: 500, w: 80, h: 80 } }, // car argmax
      { anchor: 3, classId: 0, score: 0.3, box: { cx: 300, cy: 500, w: 80, h: 80 } },
      { anchor: 4, classId: 28, score: 0.6, box: { cx: 600, cy: 400, w: 80, h: 80 } }, // suitcase argmax
      { anchor: 4, classId: 0, score: 0.5, box: { cx: 600, cy: 400, w: 80, h: 80 } },
      { anchor: 5, classId: 67, score: 0.16, box: { cx: 600, cy: 300, w: 80, h: 80 } }, // 低分但 ≥0.15
      { anchor: 5, classId: 0, score: 0.1, box: { cx: 600, cy: 300, w: 80, h: 80 } },
    ]);
    const detections = parseDetectOutput(output, {
      model: 'coco',
      classNames: COCO_CLASS_NAMES,
      keptClassIds: COCO_KEPT_CLASS_IDS,
      transform: HD_TRANSFORM,
    });
    expect(detections.map((detection) => detection.label)).toEqual([
      'person',
      'cell phone',
      'car',
      'cell phone',
    ]);
    expect(detections.map((detection) => detection.model)).toEqual(['coco', 'coco', 'coco', 'coco']);
    expect(detections[0].score).toBeCloseTo(0.9, 6);
    expect(detections[1].score).toBeCloseTo(0.8, 6);
    expect(detections[2].score).toBeCloseTo(0.8, 6);
    expect(detections[3].score).toBeCloseTo(0.16, 6);
    for (const detection of detections) {
      expect(['person', 'cell phone', 'car', 'motorcycle', 'bus', 'truck']).toContain(detection.label);
      expectNormalizedBox(detection.box);
    }
    expectNormalizedBox(detections[0].box, EXPECTED_A);
    // 保留类过滤后，suitcase 等非保留类绝不会出现在结果中；车辆类按 argmax 保留。
    expect(detections.some((detection) => detection.label === 'suitcase')).toBe(false);
    expect(detections.some((detection) => detection.label === 'car')).toBe(true);
  });

  it('车辆类：car/motorcycle/bus/truck 按 argmax 保留，bicycle/其它类被过滤', () => {
    const output = buildDetectOutput(84, 6, [
      { anchor: 0, classId: 2, score: 0.9, box: { cx: 100, cy: 320, w: 80, h: 60 } }, // car
      { anchor: 1, classId: 3, score: 0.8, box: { cx: 200, cy: 320, w: 60, h: 60 } }, // motorcycle
      { anchor: 2, classId: 5, score: 0.7, box: { cx: 300, cy: 320, w: 120, h: 80 } }, // bus
      { anchor: 3, classId: 7, score: 0.6, box: { cx: 400, cy: 320, w: 120, h: 80 } }, // truck
      { anchor: 4, classId: 1, score: 0.95, box: { cx: 500, cy: 320, w: 60, h: 60 } }, // bicycle（未保留）
      { anchor: 5, classId: 0, score: 0.5, box: { cx: 600, cy: 320, w: 40, h: 80 } }, // person
    ]);
    const detections = parseDetectOutput(output, {
      model: 'coco',
      classNames: COCO_CLASS_NAMES,
      keptClassIds: COCO_KEPT_CLASS_IDS,
      transform: HD_TRANSFORM,
    });
    expect(detections.map((detection) => detection.label)).toEqual([
      'car',
      'motorcycle',
      'bus',
      'truck',
      'person',
    ]);
    expect(detections.some((detection) => detection.label === 'bicycle')).toBe(false);
    for (const detection of detections) {
      expect(detection.model).toBe('coco');
      expect(detection.score).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
    }
  });

  it('未传入 keptClassIds 时返回所有类别（便于调试/对照）', () => {
    const output = buildDetectOutput(84, 1, [
      { anchor: 0, classId: 28, score: 0.7, box: BOX_A }, // suitcase
    ]);
    const detections = parseDetectOutput(output, {
      model: 'coco',
      classNames: COCO_CLASS_NAMES,
      transform: HD_TRANSFORM,
    });
    expect(detections).toHaveLength(1);
    expect(detections[0].label).toBe('suitcase');
  });
});

describe('parsePoseOutput', () => {
  it('解析 17 关键点、NMS、阈值、裁剪与排序', () => {
    const output = buildPoseOutput(5, [
      {
        anchor: 0,
        score: 0.9,
        box: BOX_A,
        keypoints: [
          [320, 300, 0.9], // 画面内
          [10, 10, 0.5], // 左上越界 → 裁剪
          [1000, 500, 0.2], // 右下越界 → 裁剪
        ],
      },
      { anchor: 1, score: 0.5, box: BOX_A }, // 同类重叠 → 抑制
      { anchor: 2, score: 0.2, box: BOX_B },
      { anchor: 3, score: 0.149, box: BOX_A }, // 低于下限
      { anchor: 4, score: 0.15, box: { cx: 600, cy: 300, w: 80, h: 80 } }, // 恰好 0.15 → 保留
    ]);
    const poses = parsePoseOutput(output, { transform: HD_TRANSFORM });

    expect(poses).toHaveLength(3);
    expect(poses[0].score).toBeCloseTo(0.9, 6);
    expect(poses[1].score).toBeCloseTo(0.2, 6);
    expect(poses[2].score).toBeCloseTo(0.15, 6);
    expect(poses.map((pose) => pose.keypoints.length)).toEqual([17, 17, 17]);
    expectNormalizedBox(poses[0].box, EXPECTED_A);
    expectNormalizedBox(poses[1].box, EXPECTED_B);

    // 关键点 0：模型 (320, 300) → 原图 (640, 320) → 归一化 (0.5, 320/720)。
    expect(poses[0].keypoints[0].x).toBeCloseTo(0.5, 6);
    expect(poses[0].keypoints[0].y).toBeCloseTo(320 / 720, 6);
    expect(poses[0].keypoints[0].score).toBeCloseTo(0.9, 6);
    // 关键点 1：模型 (10, 10) → 原图 (20, -260) → x=20/1280，y 裁剪到 0。
    expect(poses[0].keypoints[1].x).toBeCloseTo(20 / 1280, 6);
    expect(poses[0].keypoints[1].y).toBe(0);
    expect(poses[0].keypoints[1].score).toBeCloseTo(0.5, 6);
    // 关键点 2：模型 (1000, 500) → 原图 (2000, 720) → 裁剪到 (1, 1)。
    expect(poses[0].keypoints[2].x).toBe(1);
    expect(poses[0].keypoints[2].y).toBe(1);
    expect(poses[0].keypoints[2].score).toBeCloseTo(0.2, 6);
    // 未赋值的关键点保持在合法范围（默认 0,0,0）。
    expect(poses[0].keypoints[16]).toEqual({ x: 0, y: 0, score: 0 });

    for (const pose of poses) {
      expect(pose.score).toBeGreaterThanOrEqual(CONFIDENCE_THRESHOLD);
      expect(pose.score).toBeLessThanOrEqual(1);
      for (const keypoint of pose.keypoints) {
        expect(Number.isFinite(keypoint.x)).toBe(true);
        expect(Number.isFinite(keypoint.y)).toBe(true);
        expect(keypoint.x).toBeGreaterThanOrEqual(0);
        expect(keypoint.x).toBeLessThanOrEqual(1);
        expect(keypoint.y).toBeGreaterThanOrEqual(0);
        expect(keypoint.y).toBeLessThanOrEqual(1);
        expect(keypoint.score).toBeGreaterThanOrEqual(0);
        expect(keypoint.score).toBeLessThanOrEqual(1);
      }
      expectNormalizedBox(pose.box);
    }
  });

  it('支持 anchors-last 布局 [1, A, 56]', () => {
    const output = buildPoseOutput(1, [{ anchor: 0, score: 0.8, box: BOX_A }], 'anchors-first');
    const poses = parsePoseOutput(output, { transform: HD_TRANSFORM });
    expect(poses).toHaveLength(1);
    expect(poses[0].score).toBeCloseTo(0.8, 6);
    expect(poses[0].keypoints).toHaveLength(17);
    expectNormalizedBox(poses[0].box, EXPECTED_A);
  });

  it('通道数/rank 不符时抛错', () => {
    expect(() =>
      parsePoseOutput({ dims: [1, 84, 10], data: new Float32Array(840) }, { transform: HD_TRANSFORM }),
    ).toThrow(/56 channels/);
    expect(() =>
      parsePoseOutput(
        { dims: [1, 2, 56, 10], data: new Float32Array(1120) },
        { transform: HD_TRANSFORM },
      ),
    ).toThrow(/rank/);
  });
});
