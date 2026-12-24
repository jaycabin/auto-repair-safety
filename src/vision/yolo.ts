/**
 * 安修卫士 — YOLO 视觉后处理基础层
 *
 * 本文件只做纯函数计算：JPEG 解码、letterbox 预处理、YOLO detect / pose 输出解析、
 * NMS 与坐标归一化。不依赖 ONNX Runtime，便于单元测试；模型会话与推理在 engine.ts。
 *
 * 约定（均来自模型 ONNX 元数据与实跑确认）：
 * - 输入统一 640×640 letterbox，RGB、/255、CHW、pad 值 114（YOLO 默认灰）。
 * - coco-yolo11n.onnx：输出 [1, 84, 8400]；80 个 COCO 类，本系统保留
 *   person(0)、cell phone(67) 与车辆类 car(2)/motorcycle(3)/bus(5)/truck(7)
 *   （车辆用于 v1.2 的“车辆接近人员”扩展规则；bicycle 暂不保留）。
 * - ppe-yolo11n.onnx：输出 [1, 9, 8400]；类序 hat,nohat,novest,person,vest。
 * - pose-yolo11n.onnx：输出 [1, 56, 8400]；每 anchor = 4 框 + 1 人置信度 +
 *   17×3 关键点（x, y, score），关键点顺序见 shared/types.ts 的 RawPose 注释。
 * - 三个模型的分数列都已经是 0..1 概率（导出图内含 sigmoid），后处理不再做 sigmoid。
 * - 每个 anchor 只取分数最高的一个类别（Ultralytics 默认 multi_label=False），
 *   再做类别感知 NMS（不同类别互不抑制）。
 * - 模型输出的框/关键点坐标在 letterbox 后的 640×640 输入空间，需减去 padding、
 *   除以缩放比还原到原图像素，再除以原图宽高归一化到 0..1（并裁剪到画面内）。
 */

import { decode as decodeJpegJs } from 'jpeg-js';
import type {
  Keypoint,
  NormalizedBox,
  NormalizedPoint,
  RawDetection,
  RawPose,
} from '../shared/types';

/** 模型输入边长。 */
export const INPUT_SIZE = 640;
/** 置信度下限（含等于）。 */
export const CONFIDENCE_THRESHOLD = 0.15;
/** NMS IoU 阈值：IoU 严格大于该值才抑制。 */
export const NMS_IOU_THRESHOLD = 0.45;
/** 单帧每个模型最多保留的检测数（Ultralytics max_det 默认 300）。 */
export const MAX_DETECTIONS = 300;
/** 姿态模型关键点数量。 */
export const KEYPOINT_COUNT = 17;
/** letterbox 填充灰度（0..255）。 */
export const LETTERBOX_PAD_VALUE = 114;

/**
 * COCO 80 类名称，顺序与 coco-yolo11n.onnx 内嵌 metadata 的 names 完全一致。
 * 本系统使用：person(0)、cell phone(67) 与车辆类 car(2)/motorcycle(3)/bus(5)/truck(7)。
 */
export const COCO_CLASS_NAMES: readonly string[] = [
  'person',
  'bicycle',
  'car',
  'motorcycle',
  'airplane',
  'bus',
  'train',
  'truck',
  'boat',
  'traffic light',
  'fire hydrant',
  'stop sign',
  'parking meter',
  'bench',
  'bird',
  'cat',
  'dog',
  'horse',
  'sheep',
  'cow',
  'elephant',
  'bear',
  'zebra',
  'giraffe',
  'backpack',
  'umbrella',
  'handbag',
  'tie',
  'suitcase',
  'frisbee',
  'skis',
  'snowboard',
  'sports ball',
  'kite',
  'baseball bat',
  'baseball glove',
  'skateboard',
  'surfboard',
  'tennis racket',
  'bottle',
  'wine glass',
  'cup',
  'fork',
  'knife',
  'spoon',
  'bowl',
  'banana',
  'apple',
  'sandwich',
  'orange',
  'broccoli',
  'carrot',
  'hot dog',
  'pizza',
  'donut',
  'cake',
  'chair',
  'couch',
  'potted plant',
  'bed',
  'dining table',
  'toilet',
  'tv',
  'laptop',
  'mouse',
  'remote',
  'keyboard',
  'cell phone',
  'microwave',
  'oven',
  'toaster',
  'sink',
  'refrigerator',
  'book',
  'clock',
  'vase',
  'scissors',
  'teddy bear',
  'hair drier',
  'toothbrush',
];

export const COCO_PERSON_CLASS_ID = 0;
export const COCO_CELL_PHONE_CLASS_ID = 67;
/** v1.2 车辆类：car / motorcycle / bus / truck（bicycle 暂不启用，避免增加后处理与误报面）。 */
export const COCO_CAR_CLASS_ID = 2;
export const COCO_MOTORCYCLE_CLASS_ID = 3;
export const COCO_BUS_CLASS_ID = 5;
export const COCO_TRUCK_CLASS_ID = 7;
export const COCO_VEHICLE_CLASS_IDS: readonly number[] = [
  COCO_CAR_CLASS_ID,
  COCO_MOTORCYCLE_CLASS_ID,
  COCO_BUS_CLASS_ID,
  COCO_TRUCK_CLASS_ID,
];
/** 车辆类在输出中的标签（与 COCO_CLASS_NAMES 对应，供分析器/测试引用）。 */
export const COCO_VEHICLE_LABELS: readonly string[] = ['car', 'motorcycle', 'bus', 'truck'];
/** coco 模型只输出这些类（其余一律丢弃）。 */
export const COCO_KEPT_CLASS_IDS: readonly number[] = [
  COCO_PERSON_CLASS_ID,
  ...COCO_VEHICLE_CLASS_IDS,
  COCO_CELL_PHONE_CLASS_ID,
];

/**
 * PPE 模型类序，来自 ppe-yolo11n.onnx 内嵌 metadata：
 * {0: 'hat', 1: 'nohat', 2: 'novest', 3: 'person', 4: 'vest'}。
 */
export const PPE_CLASS_NAMES: readonly string[] = ['hat', 'nohat', 'novest', 'person', 'vest'];
/** ppe 模型 5 类全部返回。 */
export const PPE_KEPT_CLASS_IDS: readonly number[] = [0, 1, 2, 3, 4];

/** JPEG 解码后的 RGBA 图像。 */
export interface DecodedImage {
  width: number;
  height: number;
  /** RGBA，每像素 4 字节，长度 >= width * height * 4。 */
  data: Uint8Array;
}

/** letterbox 的几何信息（模型空间 ↔ 原图空间）。 */
export interface LetterboxInfo {
  /** 目标正方形边长，固定 640。 */
  size: number;
  /** min(size / width, size / height)，等价 Ultralytics 的 gain。 */
  scale: number;
  /** 实际水平缩放：resizedWidth / imageWidth（像素映射回原图时用）。 */
  scaleX: number;
  /** 实际垂直缩放：resizedHeight / imageHeight。 */
  scaleY: number;
  /** 左侧 padding 像素（整数，余数留在右侧）。 */
  padX: number;
  /** 顶部 padding 像素（整数，余数留在底部）。 */
  padY: number;
  resizedWidth: number;
  resizedHeight: number;
  imageWidth: number;
  imageHeight: number;
}

/** letterbox 输出：可直接喂给 ONNX Runtime 的 NCHW float32 张量 + 几何信息。 */
export interface LetterboxResult extends LetterboxInfo {
  /** 长度 3 * size * size，RGB 平面顺序，数值 0..1。 */
  tensor: Float32Array;
}

/** 模型原始输出（[1, C, A] 或 [1, A, C] 均可）。 */
export interface ModelOutput {
  dims: readonly number[];
  data: Float32Array;
}

/** 模型空间（640×640 letterbox 输入空间）中的框，中心点 + 宽高。 */
export interface ModelBox {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

/** NMS 候选。box 位于模型空间，classId 用于类别感知 NMS。 */
export interface NmsCandidate {
  classId: number;
  score: number;
  box: ModelBox;
}

export interface DetectPostprocessOptions {
  model: 'coco' | 'ppe';
  /** 模型完整类名列表，长度决定类别通道路数（4 + classNames.length）。 */
  classNames: readonly string[];
  /** 仅保留这些类别；缺省为全部。 */
  keptClassIds?: readonly number[];
  transform: LetterboxInfo;
  confidenceThreshold?: number;
  iouThreshold?: number;
  maxDetections?: number;
}

export interface PosePostprocessOptions {
  transform: LetterboxInfo;
  confidenceThreshold?: number;
  iouThreshold?: number;
  maxDetections?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 解码 JPEG 为 RGBA。输入可以是 Buffer（Node）或 Uint8Array。
 * 失败时抛出带 "Failed to decode JPEG" 前缀的错误，绝不返回空图。
 */
export function decodeJpeg(jpegBytes: Uint8Array): DecodedImage {
  if (!(jpegBytes instanceof Uint8Array)) {
    throw new Error('Failed to decode JPEG: input must be a Uint8Array');
  }
  if (jpegBytes.byteLength === 0) {
    throw new Error('Failed to decode JPEG: input is empty');
  }
  let decoded: { width: number; height: number; data: Uint8Array };
  try {
    decoded = decodeJpegJs(jpegBytes, { useTArray: true, formatAsRGBA: true });
  } catch (error) {
    throw new Error(`Failed to decode JPEG: ${errorMessage(error)}`);
  }
  if (!decoded || !(decoded.width > 0) || !(decoded.height > 0)) {
    throw new Error('Failed to decode JPEG: decoded image has no pixels');
  }
  if (decoded.data.length < decoded.width * decoded.height * 4) {
    throw new Error('Failed to decode JPEG: decoded RGBA buffer is truncated');
  }
  return { width: decoded.width, height: decoded.height, data: decoded.data };
}

/**
 * letterbox 预处理：等比缩放并居中贴到 size×size 画布（空余区域填 114 灰），
 * 再转成 RGB 0..1 的 NCHW float32 张量。
 *
 * 缩放使用双线性插值（与 Ultralytics/OpenCV INTER_LINEAR 对齐，边缘复制），
 * padding 计算与 Ultralytics LetterBox 一致：先四舍五入缩放尺寸，再
 * floor((size - new) / 2) 作为左/上 padding（余数落在右/下）。
 */
export function letterbox(image: DecodedImage, size: number = INPUT_SIZE): LetterboxResult {
  if (
    !image ||
    !Number.isInteger(image.width) ||
    !Number.isInteger(image.height) ||
    image.width <= 0 ||
    image.height <= 0
  ) {
    throw new Error('Invalid decoded image: width and height must be positive integers');
  }
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error(`Invalid letterbox size: ${String(size)}`);
  }
  const { width, height, data } = image;
  if (data.length < width * height * 4) {
    throw new Error(
      `Invalid decoded image: RGBA buffer ${data.length} is smaller than ${width * height * 4}`,
    );
  }

  const scale = Math.min(size / width, size / height);
  const resizedWidth = clamp(Math.round(width * scale), 1, size);
  const resizedHeight = clamp(Math.round(height * scale), 1, size);
  const padX = Math.floor((size - resizedWidth) / 2);
  const padY = Math.floor((size - resizedHeight) / 2);

  const planeSize = size * size;
  const tensor = new Float32Array(3 * planeSize);
  tensor.fill(LETTERBOX_PAD_VALUE / 255);

  // 预先算好每列的双线性采样位置与权重（只依赖 x，行循环复用）。
  const x0s = new Int32Array(resizedWidth);
  const x1s = new Int32Array(resizedWidth);
  const xWeights = new Float64Array(resizedWidth);
  for (let x = 0; x < resizedWidth; x++) {
    // 像素中心映射（与 cv2.resize INTER_LINEAR 一致），再 clamp 到源图边界。
    let srcX = ((x + 0.5) * width) / resizedWidth - 0.5;
    if (srcX < 0) srcX = 0;
    else if (srcX > width - 1) srcX = width - 1;
    const ix = Math.min(width - 1, Math.floor(srcX));
    x0s[x] = ix;
    x1s[x] = Math.min(width - 1, ix + 1);
    xWeights[x] = srcX - ix;
  }

  const rowStride = width * 4;
  for (let y = 0; y < resizedHeight; y++) {
    let srcY = ((y + 0.5) * height) / resizedHeight - 0.5;
    if (srcY < 0) srcY = 0;
    else if (srcY > height - 1) srcY = height - 1;
    const iy = Math.min(height - 1, Math.floor(srcY));
    const wy = srcY - iy;
    const wy0 = 1 - wy;
    const row0 = iy * rowStride;
    const row1 = Math.min(height - 1, iy + 1) * rowStride;
    const dstRow = (y + padY) * size + padX;

    for (let x = 0; x < resizedWidth; x++) {
      const wx = xWeights[x];
      const wx0 = 1 - wx;
      const xa = x0s[x] * 4;
      const xb = x1s[x] * 4;
      const i00 = row0 + xa;
      const i10 = row0 + xb;
      const i01 = row1 + xa;
      const i11 = row1 + xb;

      const r = (data[i00] * wx0 + data[i10] * wx) * wy0 + (data[i01] * wx0 + data[i11] * wx) * wy;
      const g =
        (data[i00 + 1] * wx0 + data[i10 + 1] * wx) * wy0 +
        (data[i01 + 1] * wx0 + data[i11 + 1] * wx) * wy;
      const b =
        (data[i00 + 2] * wx0 + data[i10 + 2] * wx) * wy0 +
        (data[i01 + 2] * wx0 + data[i11 + 2] * wx) * wy;

      const dst = dstRow + x;
      tensor[dst] = r / 255;
      tensor[planeSize + dst] = g / 255;
      tensor[2 * planeSize + dst] = b / 255;
    }
  }

  return {
    size,
    scale,
    scaleX: resizedWidth / width,
    scaleY: resizedHeight / height,
    padX,
    padY,
    resizedWidth,
    resizedHeight,
    imageWidth: width,
    imageHeight: height,
    tensor,
  };
}

/**
 * 把模型空间（letterbox 后 640 输入空间）的框还原到原图并归一化到 0..1。
 * 完全落在 padding 区域或裁剪后退化的框返回 null。
 */
export function toNormalizedBox(box: ModelBox, info: LetterboxInfo): NormalizedBox | null {
  const { cx, cy, w, h } = box;
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    w <= 0 ||
    h <= 0
  ) {
    return null;
  }
  if (
    !(info.imageWidth > 0) ||
    !(info.imageHeight > 0) ||
    !(info.scaleX > 0) ||
    !(info.scaleY > 0)
  ) {
    return null;
  }

  // 模型空间 → 原图像素。
  let x1 = (cx - w / 2 - info.padX) / info.scaleX;
  let x2 = (cx + w / 2 - info.padX) / info.scaleX;
  let y1 = (cy - h / 2 - info.padY) / info.scaleY;
  let y2 = (cy + h / 2 - info.padY) / info.scaleY;
  // 完全在画面之外（例如整个框落在 padding 里）则丢弃。
  if (x2 <= 0 || y2 <= 0 || x1 >= info.imageWidth || y1 >= info.imageHeight) {
    return null;
  }
  x1 = clamp(x1, 0, info.imageWidth);
  x2 = clamp(x2, 0, info.imageWidth);
  y1 = clamp(y1, 0, info.imageHeight);
  y2 = clamp(y2, 0, info.imageHeight);
  if (x2 - x1 <= 1e-9 || y2 - y1 <= 1e-9) return null;

  const nx = x1 / info.imageWidth;
  const ny = y1 / info.imageHeight;
  // 用 min 防止浮点误差导致 x + w > 1。
  return {
    x: clamp01(nx),
    y: clamp01(ny),
    w: clamp01(Math.min(1 - nx, (x2 - x1) / info.imageWidth)),
    h: clamp01(Math.min(1 - ny, (y2 - y1) / info.imageHeight)),
  };
}

/**
 * 把模型空间的关键点还原并归一化到 0..1；画面外的点裁剪到边缘。
 * 非有限坐标按 (0, 0) 处理（该点置信度通常也会很低）。
 */
export function toNormalizedPoint(x: number, y: number, info: LetterboxInfo): NormalizedPoint {
  const imageWidth = info.imageWidth > 0 ? info.imageWidth : 1;
  const imageHeight = info.imageHeight > 0 ? info.imageHeight : 1;
  const sx = info.scaleX > 0 ? info.scaleX : 1;
  const sy = info.scaleY > 0 ? info.scaleY : 1;
  const px = Number.isFinite(x) ? (x - info.padX) / sx : 0;
  const py = Number.isFinite(y) ? (y - info.padY) / sy : 0;
  return { x: clamp01(px / imageWidth), y: clamp01(py / imageHeight) };
}

/** 两个模型空间框的 IoU；非有限值或退化框按 0 处理。 */
export function boxIoU(a: ModelBox, b: ModelBox): number {
  const values = [a.cx, a.cy, a.w, a.h, b.cx, b.cy, b.w, b.h];
  if (values.some((value) => !Number.isFinite(value))) return 0;
  if (a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return 0;
  const ax1 = a.cx - a.w / 2;
  const ay1 = a.cy - a.h / 2;
  const ax2 = a.cx + a.w / 2;
  const ay2 = a.cy + a.h / 2;
  const bx1 = b.cx - b.w / 2;
  const by1 = b.cy - b.h / 2;
  const bx2 = b.cx + b.w / 2;
  const by2 = b.cy + b.h / 2;
  const iw = Math.min(ax2, bx2) - Math.max(ax1, bx1);
  const ih = Math.min(ay2, by2) - Math.max(ay1, by1);
  if (iw <= 0 || ih <= 0) return 0;
  const intersection = iw * ih;
  const union = a.w * a.h + b.w * b.h - intersection;
  return union > 0 ? intersection / union : 0;
}

/**
 * 类别感知 NMS：按 score 降序贪心保留；同类别且 IoU > iouThreshold 的候选被抑制，
 * 不同类别互不抑制。返回按 score 降序保留的候选（不修改入参）。
 */
export function nms<T extends NmsCandidate>(
  candidates: readonly T[],
  iouThreshold: number = NMS_IOU_THRESHOLD,
  maxDetections: number = MAX_DETECTIONS,
): T[] {
  const limit = Number.isFinite(maxDetections)
    ? Math.max(0, Math.floor(maxDetections))
    : MAX_DETECTIONS;
  if (limit === 0) return [];
  const sorted = candidates
    .filter((candidate) => Number.isFinite(candidate.score))
    .slice()
    .sort((a, b) => b.score - a.score);
  const kept: T[] = [];
  for (const candidate of sorted) {
    if (kept.length >= limit) break;
    let suppressed = false;
    for (const existing of kept) {
      if (existing.classId !== candidate.classId) continue;
      if (boxIoU(existing.box, candidate.box) > iouThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) kept.push(candidate);
  }
  return kept;
}

interface OutputLayout {
  channels: number;
  anchors: number;
  /** true: [batch, channels, anchors]；false: [batch, anchors, channels]。 */
  channelFirst: boolean;
}

function resolveOutputLayout(
  output: ModelOutput,
  expectedChannels: number,
  kind: string,
): OutputLayout {
  const dims = output.dims;
  if (!Array.isArray(dims) || dims.length < 2 || dims.length > 3) {
    throw new Error(
      `Unexpected ${kind} output rank; expected [1, ${expectedChannels}, anchors] or [1, anchors, ${expectedChannels}]`,
    );
  }
  let batch = 1;
  let first: number;
  let second: number;
  if (dims.length === 3) {
    batch = dims[0];
    first = dims[1];
    second = dims[2];
  } else {
    first = dims[0];
    second = dims[1];
  }
  if (batch !== 1) {
    throw new Error(`Unexpected ${kind} output batch size ${batch}; expected 1`);
  }
  if (!Number.isInteger(first) || !Number.isInteger(second) || first <= 0 || second <= 0) {
    throw new Error(`Invalid ${kind} output shape [${dims.join(', ')}]`);
  }
  if (first === expectedChannels) {
    return { channels: expectedChannels, anchors: second, channelFirst: true };
  }
  if (second === expectedChannels) {
    return { channels: expectedChannels, anchors: first, channelFirst: false };
  }
  throw new Error(
    `Unexpected ${kind} output shape [${dims.join(', ')}]; expected ${expectedChannels} channels`,
  );
}

function assertOutputLength(output: ModelOutput, layout: OutputLayout, kind: string): void {
  const required = layout.channels * layout.anchors;
  if (output.data.length < required) {
    throw new Error(
      `Invalid ${kind} output data: got ${output.data.length} values, expected at least ${required}`,
    );
  }
}

/**
 * 解析 detect 模型输出（coco / ppe），返回按 score 降序的检测。
 * 每个 anchor 只取最高分类别（Ultralytics 单标签），再按 keptClassIds 过滤，
 * 然后类别感知 NMS，最后坐标还原/归一化。低于阈值或退化框丢弃。
 */
export function parseDetectOutput(
  output: ModelOutput,
  options: DetectPostprocessOptions,
): RawDetection[] {
  const confidenceThreshold = options.confidenceThreshold ?? CONFIDENCE_THRESHOLD;
  const iouThreshold = options.iouThreshold ?? NMS_IOU_THRESHOLD;
  const maxDetections = options.maxDetections ?? MAX_DETECTIONS;
  const classNames = options.classNames;
  const expectedChannels = 4 + classNames.length;
  const kind = `YOLO detect (${options.model})`;
  const layout = resolveOutputLayout(output, expectedChannels, kind);
  assertOutputLength(output, layout, kind);

  const keptIds =
    options.keptClassIds ?? classNames.map((_, index) => index);
  const keptSet = new Set<number>(
    keptIds.filter((id) => Number.isInteger(id) && id >= 0 && id < classNames.length),
  );
  if (keptSet.size === 0) return [];

  const read = (channel: number, anchor: number): number =>
    layout.channelFirst
      ? output.data[channel * layout.anchors + anchor]
      : output.data[anchor * layout.channels + channel];

  const candidates: NmsCandidate[] = [];
  for (let anchor = 0; anchor < layout.anchors; anchor++) {
    const cx = read(0, anchor);
    const cy = read(1, anchor);
    const w = read(2, anchor);
    const h = read(3, anchor);
    if (
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      w <= 0 ||
      h <= 0
    ) {
      continue;
    }

    // 单标签：取分数最高的类别（与 Ultralytics 默认 non_max_suppression 一致）。
    let bestClass = -1;
    let bestScore = -Infinity;
    for (let classId = 0; classId < classNames.length; classId++) {
      const score = read(4 + classId, anchor);
      if (score > bestScore) {
        bestScore = score;
        bestClass = classId;
      }
    }
    if (bestClass < 0 || !Number.isFinite(bestScore)) continue;
    if (bestScore < confidenceThreshold) continue;
    if (!keptSet.has(bestClass)) continue;

    candidates.push({ classId: bestClass, score: bestScore, box: { cx, cy, w, h } });
  }

  const selected = nms(candidates, iouThreshold, maxDetections);
  const detections: RawDetection[] = [];
  for (const candidate of selected) {
    const box = toNormalizedBox(candidate.box, options.transform);
    if (!box) continue;
    const label = classNames[candidate.classId];
    if (!label) continue;
    detections.push({
      model: options.model,
      label,
      score: clamp01(candidate.score),
      box,
    });
  }
  return detections;
}

/**
 * 解析 pose 模型输出（[1, 56, 8400] 或 [1, 8400, 56]），返回按 score 降序的姿态。
 * 每 anchor = 4 框 + 1 人置信度 + 17×(x, y, score)；框与关键点都归一化到 0..1。
 */
export function parsePoseOutput(
  output: ModelOutput,
  options: PosePostprocessOptions,
): RawPose[] {
  const confidenceThreshold = options.confidenceThreshold ?? CONFIDENCE_THRESHOLD;
  const iouThreshold = options.iouThreshold ?? NMS_IOU_THRESHOLD;
  const maxDetections = options.maxDetections ?? MAX_DETECTIONS;
  const expectedChannels = 4 + 1 + KEYPOINT_COUNT * 3;
  const kind = 'YOLO pose';
  const layout = resolveOutputLayout(output, expectedChannels, kind);
  assertOutputLength(output, layout, kind);

  const read = (channel: number, anchor: number): number =>
    layout.channelFirst
      ? output.data[channel * layout.anchors + anchor]
      : output.data[anchor * layout.channels + channel];

  const candidates: Array<NmsCandidate & { anchor: number }> = [];
  for (let anchor = 0; anchor < layout.anchors; anchor++) {
    const score = read(4, anchor);
    if (!Number.isFinite(score) || score < confidenceThreshold) continue;
    const cx = read(0, anchor);
    const cy = read(1, anchor);
    const w = read(2, anchor);
    const h = read(3, anchor);
    if (
      !Number.isFinite(cx) ||
      !Number.isFinite(cy) ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      w <= 0 ||
      h <= 0
    ) {
      continue;
    }
    candidates.push({ classId: 0, score, box: { cx, cy, w, h }, anchor });
  }

  const selected = nms(candidates, iouThreshold, maxDetections);
  const poses: RawPose[] = [];
  for (const candidate of selected) {
    const box = toNormalizedBox(candidate.box, options.transform);
    if (!box) continue;
    const keypoints: Keypoint[] = [];
    for (let k = 0; k < KEYPOINT_COUNT; k++) {
      const base = 5 + k * 3;
      const rawX = read(base, candidate.anchor);
      const rawY = read(base + 1, candidate.anchor);
      const rawScore = read(base + 2, candidate.anchor);
      const point = toNormalizedPoint(rawX, rawY, options.transform);
      keypoints.push({
        x: point.x,
        y: point.y,
        score: clamp01(Number.isFinite(rawScore) ? rawScore : 0),
      });
    }
    poses.push({
      score: clamp01(candidate.score),
      box,
      keypoints,
    });
  }
  return poses;
}
