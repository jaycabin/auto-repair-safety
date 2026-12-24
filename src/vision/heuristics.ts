/**
 * 安修卫士 — v1.2 扩展规则启发式（纯像素/姿态分析，不依赖 ONNX Runtime）
 *
 * 输出 RawDetection（model: 'heuristic'），由主进程分析器消费：
 * - 场景级：fire / smoke（全局候选，低分辨率网格 + 时序状态；排除人员/车辆框内区域）；
 * - 人员级 PPE：goggles / nogoggles、glove / noglove、mask / nomask
 *   （用姿态关键点定位眼带、下半脸、手部，做局部肤色/非肤色覆盖统计）。
 *
 * 设计取向：
 * - 仅当启用规则列表包含相应规则时才计算；未启用的场景规则会清空其时序状态，
 *   避免“关闭一段时间后重新启用”沿用旧帧造成误触发。
 * - 分数是规则内部归一化证据（0..1），门限由分析器按灵敏度应用（THRESHOLDS.heuristic）。
 * - 阈值保守：火焰要求暖色区域 + 帧间闪烁；烟雾要求低饱和/低纹理 + 帧间漂移；
 *   静态暖色物（如未入框的反光背心）与静态灰墙本身不会越过标准门限。
 * - 启发式存在固有误报（反光、焊接弧光、暖色灯光、蒸汽、灰尘等），默认关闭，
 *   结果仅作提示，需现场核实。
 */

import { MIN_PERSON_HEIGHT } from '../shared/defaults';
import type {
  ExtendedRuleKey,
  Keypoint,
  NormalizedBox,
  RawDetection,
  RawPose,
} from '../shared/types';
import type { DecodedImage } from './yolo';
import {
  HEURISTIC_KP_MIN,
  MIN_FACE_REGION_PIXELS,
  MIN_FACE_REGION_PX,
  MIN_FACE_WIDTH_PX,
  MIN_HAND_REGION_PIXELS,
  MIN_HAND_REGION_PX,
  PPE_COVERAGE_NEGATIVE,
  PPE_COVERAGE_POSITIVE,
} from './heuristicConstants';

/* ---------------------------- 场景级参数 ---------------------------- */

/** 低分辨率分析网格最长边（cell 数）；越小越快、越粗。 */
const MAX_GRID_DIM = 64;
/** 超过该间隔的相邻帧不参与闪烁/漂移比较（画面可能已切换）。 */
const SCENE_HISTORY_MAX_GAP_MS = 2500;
/** 火焰候选占“可用网格”的比例达到该值时强度记为 1。 */
const FIRE_FULL_FRACTION = 0.05;
/** 至少这么多网格单元才考虑火焰候选（过滤孤立噪点）。 */
const FIRE_MIN_CELLS = 3;
/** 火焰帧间平均亮度变化达到该值（0..1）时闪烁分量的亮度项记满。 */
const FIRE_LUMA_DELTA_FULL = 0.12;
/** 烟雾候选占“可用网格”的比例达到该值时强度记为 1。 */
const SMOKE_FULL_FRACTION = 0.08;
/** 至少这么多网格单元才考虑烟雾候选。 */
const SMOKE_MIN_CELLS = 12;
/** 烟雾质心帧间位移达到该值（画面归一化）时漂移项记满。 */
const SMOKE_DRIFT_DELTA_FULL = 0.04;
/** 人员/车辆框向外扩张的排除边距（归一化）。 */
const SCENE_EXCLUDE_MARGIN = 0.02;

/** 对外暴露的场景启发式阈值快照（测试/报告用）。 */
export const SCENE_HEURISTIC_THRESHOLDS = {
  maxGridDim: MAX_GRID_DIM,
  historyMaxGapMs: SCENE_HISTORY_MAX_GAP_MS,
  excludeMargin: SCENE_EXCLUDE_MARGIN,
  fire: {
    fullFraction: FIRE_FULL_FRACTION,
    minCells: FIRE_MIN_CELLS,
    lumaDeltaFull: FIRE_LUMA_DELTA_FULL,
  },
  smoke: {
    fullFraction: SMOKE_FULL_FRACTION,
    minCells: SMOKE_MIN_CELLS,
    driftDeltaFull: SMOKE_DRIFT_DELTA_FULL,
  },
  ppe: {
    coveragePositive: PPE_COVERAGE_POSITIVE,
    coverageNegative: PPE_COVERAGE_NEGATIVE,
  },
} as const;

/** 场景排除框里视为“人员/车辆”的检测标签（与 yolo.ts 的 COCO_KEPT 对齐）。 */
const SCENE_EXCLUDE_LABELS = new Set(['person', 'car', 'motorcycle', 'bus', 'truck', 'bicycle']);

/* ------------------------------------------------------------------ */
/* 通用工具                                                            */
/* ------------------------------------------------------------------ */

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return clamp(value, 0, 1);
}

function validBox(box: NormalizedBox | undefined): box is NormalizedBox {
  return (
    !!box &&
    Number.isFinite(box.x) &&
    Number.isFinite(box.y) &&
    Number.isFinite(box.w) &&
    Number.isFinite(box.h) &&
    box.w > 0.004 &&
    box.h > 0.004
  );
}

/* ------------------------------------------------------------------ */
/* 场景级：低分辨率网格                                                */
/* ------------------------------------------------------------------ */

interface CellGrid {
  cols: number;
  rows: number;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  /** 平均亮度 0..255 */
  luma: Float32Array;
  /** 饱和度 0..1（由平均色计算） */
  sat: Float32Array;
  /** 单元内亮度标准差（纹理强度） */
  texture: Float32Array;
  /** 1=可用（未被人员/车辆框排除），0=排除 */
  eligible: Uint8Array;
  eligibleCount: number;
}

/**
 * 将解码图像降采样为低分辨率网格：每个 cell 取平均 RGB、平均亮度、饱和度与
 * 单元内亮度标准差。人员/车辆框（含少量边距）覆盖的 cell 标记为不可用，
 * 避免把反光背心、车灯/车身反光计入火焰/烟雾候选。
 */
function buildGrid(image: DecodedImage, excludeBoxes: readonly NormalizedBox[]): CellGrid {
  const { width, height, data } = image;
  const maxDim = Math.max(width, height);
  const scale = Math.min(1, MAX_GRID_DIM / maxDim);
  const cols = Math.max(1, Math.round(width * scale));
  const rows = Math.max(1, Math.round(height * scale));
  const total = cols * rows;
  const grid: CellGrid = {
    cols,
    rows,
    r: new Float32Array(total),
    g: new Float32Array(total),
    b: new Float32Array(total),
    luma: new Float32Array(total),
    sat: new Float32Array(total),
    texture: new Float32Array(total),
    eligible: new Uint8Array(total),
    eligibleCount: 0,
  };

  for (let cy = 0; cy < rows; cy++) {
    const y0 = Math.min(height - 1, Math.floor((cy * height) / rows));
    const y1 = Math.max(y0 + 1, Math.min(height, Math.floor(((cy + 1) * height) / rows)));
    for (let cx = 0; cx < cols; cx++) {
      const x0 = Math.min(width - 1, Math.floor((cx * width) / cols));
      const x1 = Math.max(x0 + 1, Math.min(width, Math.floor(((cx + 1) * width) / cols)));
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumL = 0;
      let sumL2 = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        let offset = (y * width + x0) * 4;
        for (let x = x0; x < x1; x++, offset += 4) {
          const r = data[offset];
          const g = data[offset + 1];
          const b = data[offset + 2];
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          sumR += r;
          sumG += g;
          sumB += b;
          sumL += l;
          sumL2 += l * l;
          count += 1;
        }
      }
      if (count <= 0) continue;
      const idx = cy * cols + cx;
      const r = sumR / count;
      const g = sumG / count;
      const b = sumB / count;
      const luma = sumL / count;
      const variance = Math.max(0, sumL2 / count - luma * luma);
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      grid.r[idx] = r;
      grid.g[idx] = g;
      grid.b[idx] = b;
      grid.luma[idx] = luma;
      grid.sat[idx] = max > 0 ? (max - min) / max : 0;
      grid.texture[idx] = Math.sqrt(variance);
    }
  }

  const expanded = excludeBoxes.filter(validBox).map((box) => ({
    x: box.x - SCENE_EXCLUDE_MARGIN,
    y: box.y - SCENE_EXCLUDE_MARGIN,
    w: box.w + SCENE_EXCLUDE_MARGIN * 2,
    h: box.h + SCENE_EXCLUDE_MARGIN * 2,
  }));
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const idx = cy * cols + cx;
      const px = (cx + 0.5) / cols;
      const py = (cy + 0.5) / rows;
      let excluded = false;
      for (const box of expanded) {
        if (px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h) {
          excluded = true;
          break;
        }
      }
      grid.eligible[idx] = excluded ? 0 : 1;
      if (!excluded) grid.eligibleCount += 1;
    }
  }
  return grid;
}

/** 火焰色：亮暖色（橙/黄/红），排除偏绿青与低饱和白。 */
function isFireLike(r: number, g: number, b: number, luma: number, sat: number): boolean {
  if (luma < 85 || r < 110) return false;
  if (r - b < 55) return false;
  if (r < g - 12) return false;
  if (sat < 0.32) return false;
  return true;
}

/** 烟雾色：低饱和、中等亮度、单元内低纹理（灰白烟；深色烟不在启发式范围）。 */
function isSmokeLike(luma: number, sat: number, texture: number): boolean {
  if (sat > 0.18) return false;
  if (luma < 80 || luma > 232) return false;
  if (texture > 14) return false;
  return true;
}

interface FireHistory {
  cols: number;
  rows: number;
  mask: Uint8Array;
  luma: Float32Array;
  count: number;
  at: number;
}

interface SmokeHistory {
  cols: number;
  rows: number;
  mask: Uint8Array;
  count: number;
  /** 烟雾候选网格质心（画面归一化坐标） */
  cx: number;
  cy: number;
  at: number;
}

function cellsToBox(mask: Uint8Array, cols: number, rows: number): NormalizedBox | null {
  let minX = cols;
  let minY = rows;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!mask[y * cols + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0 || maxY < 0) return null;
  return {
    x: clamp01(minX / cols),
    y: clamp01(minY / rows),
    w: clamp01((maxX + 1 - minX) / cols),
    h: clamp01((maxY + 1 - minY) / rows),
  };
}

/** 收集火焰/烟雾的排除框：人员（coco/ppe）与车辆（coco）框 + 所有姿态框。 */
function sceneExclusionBoxes(
  detections: readonly RawDetection[],
  poses: readonly RawPose[],
): NormalizedBox[] {
  const boxes: NormalizedBox[] = [];
  for (const det of detections) {
    if (det.model !== 'coco' && det.model !== 'ppe') continue;
    if (SCENE_EXCLUDE_LABELS.has(det.label)) boxes.push(det.box);
  }
  for (const pose of poses) boxes.push(pose.box);
  return boxes.filter(validBox);
}

/* ------------------------------------------------------------------ */
/* 人员级 PPE：像素区域覆盖统计                                        */
/* ------------------------------------------------------------------ */

interface PointPx {
  x: number;
  y: number;
}

interface PixelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function kpToPx(image: DecodedImage, kp: Keypoint | undefined): PointPx | null {
  if (!kp || !Number.isFinite(kp.score) || kp.score < HEURISTIC_KP_MIN) return null;
  if (!Number.isFinite(kp.x) || !Number.isFinite(kp.y)) return null;
  return { x: kp.x * image.width, y: kp.y * image.height };
}

function clampRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  height: number,
): PixelRect | null {
  const left = Math.max(0, Math.min(width, Math.floor(x0)));
  const top = Math.max(0, Math.min(height, Math.floor(y0)));
  const right = Math.max(0, Math.min(width, Math.ceil(x1)));
  const bottom = Math.max(0, Math.min(height, Math.ceil(y1)));
  if (right - left < 1 || bottom - top < 1) return null;
  return { x0: left, y0: top, x1: right, y1: bottom };
}

function rectToBox(rect: PixelRect, image: DecodedImage): NormalizedBox {
  return {
    x: clamp01(rect.x0 / image.width),
    y: clamp01(rect.y0 / image.height),
    w: clamp01((rect.x1 - rect.x0) / image.width),
    h: clamp01((rect.y1 - rect.y0) / image.height),
  };
}

/**
 * 肤色启发式：r 明显大于 g/b、中等饱和度。深色皮肤、偏黄/偏红的肤色、棕色皮革
 * 等可能被误判；这是公开模型下的通用近似，仅用于局部覆盖统计。
 */
function isSkinPixel(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max <= 0) return false;
  if (r < 70) return false;
  if (r < g || g < b - 8) return false;
  if (r - g < 10 || r - b < 22) return false;
  const sat = (max - min) / max;
  if (sat < 0.14 || sat > 0.62) return false;
  return true;
}

interface RegionStats {
  total: number;
  skin: number;
  /** 非肤色像素占比（0..1） */
  nonSkinRatio: number;
}

function regionStats(image: DecodedImage, rect: PixelRect): RegionStats {
  let total = 0;
  let skin = 0;
  for (let y = rect.y0; y < rect.y1; y++) {
    let offset = (y * image.width + rect.x0) * 4;
    for (let x = rect.x0; x < rect.x1; x++, offset += 4) {
      total += 1;
      if (isSkinPixel(image.data[offset], image.data[offset + 1], image.data[offset + 2])) skin += 1;
    }
  }
  return { total, skin, nonSkinRatio: total > 0 ? 1 - skin / total : 0 };
}

interface CoverageEvidence {
  positive: boolean;
  score: number;
}

/** 非肤色覆盖率 → 正/负证据；中间区间返回 null（证据不足）。 */
function coverageEvidence(coverage: number): CoverageEvidence | null {
  if (coverage >= PPE_COVERAGE_POSITIVE) {
    const margin = clamp01((coverage - PPE_COVERAGE_POSITIVE) / 0.35);
    return { positive: true, score: 0.55 + 0.45 * margin };
  }
  if (coverage <= PPE_COVERAGE_NEGATIVE) {
    const margin = clamp01((PPE_COVERAGE_NEGATIVE - coverage) / 0.35);
    return { positive: false, score: 0.55 + 0.45 * margin };
  }
  return null;
}

function validPoseForHeuristics(pose: RawPose | undefined): pose is RawPose {
  return !!pose && pose.keypoints.length >= 17 && validBox(pose.box);
}

/**
 * 人员级 PPE 启发式（无时序状态，纯函数）：
 * - goggles：由双眼/双耳定位面部宽度，取眼带区域（眼中心附近）统计非肤色覆盖；
 * - mask：由鼻部与面部宽度定位下半脸区域；
 * - gloves：由腕部（及可见肘部方向）定位手部区域，逐手判断。
 *
 * 仅当人物框高度 >= MIN_PERSON_HEIGHT、局部区域达到最小像素尺寸时才输出证据；
 * 关键点不可见 / 区域过小 / 覆盖率为中间区间时不输出（由分析器决定 unknown 或兜底）。
 * 正/负向标签按 shared/types.ts 的 RawDetection 注释：goggles/glove/mask 为正，
 * nogoggles/noglove/nomask 为负。
 */
export function analyzePpeHeuristics(
  image: DecodedImage,
  poses: readonly RawPose[],
  enabledRules: readonly ExtendedRuleKey[],
): RawDetection[] {
  const enabled = new Set<ExtendedRuleKey>(enabledRules);
  const wantGoggles = enabled.has('goggles');
  const wantGloves = enabled.has('gloves');
  const wantMask = enabled.has('mask');
  if (!wantGoggles && !wantGloves && !wantMask) return [];
  if (!image || !(image.width > 0) || !(image.height > 0)) return [];

  const out: RawDetection[] = [];

  for (const pose of poses) {
    if (!validPoseForHeuristics(pose)) continue;
    const box = pose.box;
    // 人物过小：局部区域没有统计意义，不输出任何 PPE 启发式证据。
    if (box.h < MIN_PERSON_HEIGHT) continue;
    const kps = pose.keypoints;

    const eyes = [1, 2]
      .map((index) => kpToPx(image, kps[index]))
      .filter((point): point is PointPx => point !== null);
    const ears = [3, 4]
      .map((index) => kpToPx(image, kps[index]))
      .filter((point): point is PointPx => point !== null);
    const nose = kpToPx(image, kps[0]);

    // 面部宽度：优先双耳间距（耳到耳略宽于面宽，乘 0.82）；否则用双眼间距估算（约 1/2.4 面宽）。
    let faceWidth: number | null = null;
    if (ears.length === 2) {
      const width = Math.abs(ears[0].x - ears[1].x) * 0.82;
      if (width >= MIN_FACE_WIDTH_PX) faceWidth = width;
    }
    if (faceWidth === null && eyes.length === 2) {
      const width = Math.abs(eyes[0].x - eyes[1].x) * 2.4;
      if (width >= MIN_FACE_WIDTH_PX) faceWidth = width;
    }

    // 护目镜：眼带区域（以可见眼中心定位，略向下偏，避开头发/额头）。
    if (wantGoggles && faceWidth !== null && eyes.length >= 1) {
      const cx = eyes.length === 2 ? (eyes[0].x + eyes[1].x) / 2 : eyes[0].x;
      const cy = eyes.length === 2 ? (eyes[0].y + eyes[1].y) / 2 : eyes[0].y;
      const w = faceWidth;
      const h = Math.max(MIN_FACE_REGION_PX, faceWidth * 0.36);
      const rect = clampRect(cx - w / 2, cy - h * 0.35, cx + w / 2, cy + h * 0.65, image.width, image.height);
      if (
        rect &&
        rect.x1 - rect.x0 >= MIN_FACE_REGION_PX &&
        rect.y1 - rect.y0 >= MIN_FACE_REGION_PX
      ) {
        const stats = regionStats(image, rect);
        if (stats.total >= MIN_FACE_REGION_PIXELS) {
          const evidence = coverageEvidence(stats.nonSkinRatio);
          if (evidence) {
            out.push({
              model: 'heuristic',
              label: evidence.positive ? 'goggles' : 'nogoggles',
              score: evidence.score,
              box: rectToBox(rect, image),
            });
          }
        }
      }
    }

    // 口罩：下半脸区域（鼻部下方至下颌）。
    if (wantMask && faceWidth !== null && nose) {
      const w = faceWidth * 0.8;
      const h = Math.max(MIN_FACE_REGION_PX, faceWidth * 0.55);
      const rect = clampRect(
        nose.x - w / 2,
        nose.y - h * 0.12,
        nose.x + w / 2,
        nose.y + h * 0.88,
        image.width,
        image.height,
      );
      if (
        rect &&
        rect.x1 - rect.x0 >= MIN_FACE_REGION_PX &&
        rect.y1 - rect.y0 >= MIN_FACE_REGION_PX
      ) {
        const stats = regionStats(image, rect);
        if (stats.total >= MIN_FACE_REGION_PIXELS) {
          const evidence = coverageEvidence(stats.nonSkinRatio);
          if (evidence) {
            out.push({
              model: 'heuristic',
              label: evidence.positive ? 'mask' : 'nomask',
              score: evidence.score,
              box: rectToBox(rect, image),
            });
          }
        }
      }
    }

    // 手套：分别看左右腕；任一可见手判定“未佩戴”则按缺失上报（安全优先），
    // 否则所有可见且可判定的手都“已佩戴”才输出正向证据。
    if (wantGloves) {
      const hands: Array<{ positive: boolean; score: number; box: NormalizedBox }> = [];
      const sides: ReadonlyArray<{ elbow: number; wrist: number }> = [
        { elbow: 7, wrist: 9 },
        { elbow: 8, wrist: 10 },
      ];
      for (const side of sides) {
        const wrist = kpToPx(image, kps[side.wrist]);
        if (!wrist) continue;
        const elbow = kpToPx(image, kps[side.elbow]);
        let radius = clamp(image.width * 0.02, MIN_HAND_REGION_PX, 40);
        let cx = wrist.x;
        let cy = wrist.y;
        if (elbow) {
          const forearm = Math.hypot(wrist.x - elbow.x, wrist.y - elbow.y);
          if (forearm > 1) {
            radius = clamp(forearm * 0.28, MIN_HAND_REGION_PX, 70);
            // 手在腕部之外（沿前臂方向前移一点），避免把袖口算进手部区域。
            cx = wrist.x + (wrist.x - elbow.x) * 0.35;
            cy = wrist.y + (wrist.y - elbow.y) * 0.35;
          }
        }
        const rect = clampRect(cx - radius, cy - radius, cx + radius, cy + radius, image.width, image.height);
        if (
          !rect ||
          rect.x1 - rect.x0 < MIN_HAND_REGION_PX ||
          rect.y1 - rect.y0 < MIN_HAND_REGION_PX
        ) {
          continue;
        }
        const stats = regionStats(image, rect);
        if (stats.total < MIN_HAND_REGION_PIXELS) continue;
        const evidence = coverageEvidence(stats.nonSkinRatio);
        if (!evidence) continue;
        hands.push({ positive: evidence.positive, score: evidence.score, box: rectToBox(rect, image) });
      }
      const negatives = hands.filter((hand) => !hand.positive).sort((a, b) => b.score - a.score);
      const positives = hands.filter((hand) => hand.positive).sort((a, b) => a.score - b.score);
      if (negatives.length > 0) {
        out.push({ model: 'heuristic', label: 'noglove', score: negatives[0].score, box: negatives[0].box });
      } else if (positives.length > 0) {
        out.push({ model: 'heuristic', label: 'glove', score: positives[0].score, box: positives[0].box });
      }
    }
  }

  return out;
}

/* ------------------------------------------------------------------ */
/* 帧级入口：场景启发式（带时序状态）+ PPE 启发式                      */
/* ------------------------------------------------------------------ */

export interface ExtendedHeuristicInput {
  image: DecodedImage;
  detections: readonly RawDetection[];
  poses: readonly RawPose[];
  enabledExtendedRules: readonly ExtendedRuleKey[];
  /** 可选帧时间（毫秒）；缺省用 Date.now()。用于判断时序历史是否过期。 */
  now?: number;
}

/**
 * 扩展启发式状态机（每个 worker 一个实例，逐帧调用 analyze）。
 * - 场景规则 fire/smoke 维护时序历史；未启用时清空历史。
 * - PPE 规则无时序状态。
 */
export class ExtendedHeuristics {
  private fireHistory: FireHistory | undefined;
  private smokeHistory: SmokeHistory | undefined;

  /**
   * 重置时序状态。rules 缺省或空数组 = 重置全部；
   * 非空列表时仅重置列出的规则（goggles/gloves/mask 无时序状态，属无操作）。
   */
  reset(rules?: readonly ExtendedRuleKey[]): void {
    if (!rules || rules.length === 0) {
      this.fireHistory = undefined;
      this.smokeHistory = undefined;
      return;
    }
    if (rules.includes('fire')) this.fireHistory = undefined;
    if (rules.includes('smoke')) this.smokeHistory = undefined;
  }

  analyze(input: ExtendedHeuristicInput): RawDetection[] {
    const { image, detections, poses, enabledExtendedRules } = input;
    const now = Number.isFinite(input.now) ? (input.now as number) : Date.now();
    const enabled = new Set<ExtendedRuleKey>(enabledExtendedRules);
    const out: RawDetection[] = [];

    const wantFire = enabled.has('fire');
    const wantSmoke = enabled.has('smoke');
    if (wantFire || wantSmoke) {
      if (!wantFire) this.fireHistory = undefined;
      if (!wantSmoke) this.smokeHistory = undefined;
      const grid = buildGrid(image, sceneExclusionBoxes(detections, poses));
      if (wantFire) {
        const fire = this.analyzeFire(grid, now);
        if (fire) out.push(fire);
      }
      if (wantSmoke) {
        const smoke = this.analyzeSmoke(grid, now);
        if (smoke) out.push(smoke);
      }
    } else {
      // 两条场景规则都未启用：清空历史，重新启用时从零开始。
      this.fireHistory = undefined;
      this.smokeHistory = undefined;
    }

    if (enabled.has('goggles') || enabled.has('gloves') || enabled.has('mask')) {
      out.push(...analyzePpeHeuristics(image, poses, enabledExtendedRules));
    }

    return out;
  }

  /**
   * 火焰：暖色网格占比（强度）+ 帧间闪烁（候选掩码 XOR 比例与平均亮度变化）。
   * 首帧或历史不连续时闪烁分量为 0，仅凭暖色静态区域不会越过标准门限。
   */
  private analyzeFire(grid: CellGrid, now: number): RawDetection | null {
    const { cols, rows } = grid;
    const total = cols * rows;
    const mask = new Uint8Array(total);
    let count = 0;
    for (let i = 0; i < total; i++) {
      if (!grid.eligible[i]) continue;
      if (isFireLike(grid.r[i], grid.g[i], grid.b[i], grid.luma[i], grid.sat[i])) {
        mask[i] = 1;
        count += 1;
      }
    }

    let flicker = 0;
    const prev = this.fireHistory;
    if (
      prev &&
      prev.cols === cols &&
      prev.rows === rows &&
      prev.count >= FIRE_MIN_CELLS
    ) {
      const gap = now - prev.at;
      if (gap >= 0 && gap <= SCENE_HISTORY_MAX_GAP_MS) {
        let union = 0;
        let xor = 0;
        let deltaSum = 0;
        for (let i = 0; i < total; i++) {
          const current = mask[i] === 1;
          const previous = prev.mask[i] === 1;
          if (!current && !previous) continue;
          union += 1;
          if (current !== previous) xor += 1;
          deltaSum += Math.abs(grid.luma[i] - prev.luma[i]) / 255;
        }
        const xorFrac = union > 0 ? xor / union : 0;
        const delta = union > 0 ? deltaSum / union : 0;
        flicker = clamp01(0.6 * xorFrac + 0.6 * clamp01(delta / FIRE_LUMA_DELTA_FULL));
      }
    }

    this.fireHistory = { cols, rows, mask, luma: grid.luma, count, at: now };
    if (count < FIRE_MIN_CELLS || grid.eligibleCount <= 0) return null;

    const strength = clamp01(count / grid.eligibleCount / FIRE_FULL_FRACTION);
    const score = clamp01(0.65 * flicker + 0.35 * strength);
    const box = cellsToBox(mask, cols, rows);
    if (!box || score <= 0.02) return null;
    return { model: 'heuristic', label: 'fire', score, box };
  }

  /**
   * 烟雾：低饱和/低纹理网格占比（强度）+ 帧间漂移（候选掩码 XOR 比例与质心位移）。
   * 静态低饱和区域（灰墙等）没有漂移，仅凭强度不会越过标准门限。
   */
  private analyzeSmoke(grid: CellGrid, now: number): RawDetection | null {
    const { cols, rows } = grid;
    const total = cols * rows;
    const mask = new Uint8Array(total);
    let count = 0;
    let sumX = 0;
    let sumY = 0;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        if (!grid.eligible[i]) continue;
        if (isSmokeLike(grid.luma[i], grid.sat[i], grid.texture[i])) {
          mask[i] = 1;
          count += 1;
          sumX += (x + 0.5) / cols;
          sumY += (y + 0.5) / rows;
        }
      }
    }
    const cx = count > 0 ? sumX / count : 0;
    const cy = count > 0 ? sumY / count : 0;

    let drift = 0;
    const prev = this.smokeHistory;
    if (
      prev &&
      prev.cols === cols &&
      prev.rows === rows &&
      prev.count >= SMOKE_MIN_CELLS
    ) {
      const gap = now - prev.at;
      if (gap >= 0 && gap <= SCENE_HISTORY_MAX_GAP_MS) {
        let union = 0;
        let xor = 0;
        for (let i = 0; i < total; i++) {
          const current = mask[i] === 1;
          const previous = prev.mask[i] === 1;
          if (!current && !previous) continue;
          union += 1;
          if (current !== previous) xor += 1;
        }
        const xorFrac = union > 0 ? xor / union : 0;
        const displacement = Math.hypot(cx - prev.cx, cy - prev.cy);
        const deltaNorm = clamp01(displacement / SMOKE_DRIFT_DELTA_FULL);
        drift = clamp01(0.55 * xorFrac + 0.65 * deltaNorm);
      }
    }

    this.smokeHistory = { cols, rows, mask, count, cx, cy, at: now };
    if (count < SMOKE_MIN_CELLS || grid.eligibleCount <= 0) return null;

    const strength = clamp01(count / grid.eligibleCount / SMOKE_FULL_FRACTION);
    const score = clamp01(0.65 * drift + 0.35 * strength);
    const box = cellsToBox(mask, cols, rows);
    if (!box || score <= 0.02) return null;
    return { model: 'heuristic', label: 'smoke', score, box };
  }
}

/** 供测试/外部诊断：判断给定图像尺寸下的网格尺寸（与 buildGrid 同一公式）。 */
export function heuristicGridSize(image: Pick<DecodedImage, 'width' | 'height'>): {
  cols: number;
  rows: number;
} {
  const maxDim = Math.max(image.width, image.height, 1);
  const scale = Math.min(1, MAX_GRID_DIM / maxDim);
  return {
    cols: Math.max(1, Math.round(image.width * scale)),
    rows: Math.max(1, Math.round(image.height * scale)),
  };
}

