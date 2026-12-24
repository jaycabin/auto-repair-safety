import { randomUUID } from 'node:crypto';
import type {
  EventRecord,
  Keypoint,
  ModelProfile,
  NormalizedBox,
  NormalizedPoint,
  PersonAnalysis,
  Posture,
  PpeState,
  RawDetection,
  RawPose,
  RuleKey,
  RuleSettingsMap,
  Sensitivity,
  VisionFrameResult,
  Zone,
} from '../shared/types';
import {
  DEFAULT_OCCUPANCY_LIMIT,
  DEFAULT_VEHICLE_PROXIMITY,
  MIN_PERSON_HEIGHT,
  OCCUPANCY_LIMIT_MAX,
  OCCUPANCY_LIMIT_MIN,
  POSTURE_LABELS,
  RULE_META,
  RULE_KEYS,
  THRESHOLDS,
  VEHICLE_PROXIMITY_MAX,
  VEHICLE_PROXIMITY_MIN,
  isRuleSupportedByProfile,
} from '../shared/defaults';
import { isScheduleActive } from '../shared/schedule';
import { PPE_HEURISTIC_MIN_PERSON_HEIGHT } from '../vision/heuristicConstants';
import { normalizeModelProfile, profileSupportsModel } from '../vision/profiles';

// 档位→规则支持矩阵以 src/shared/defaults.ts 为唯一来源（UI/后端共用）；这里原样再导出便于既有引用。
export { isRuleSupportedByProfile };

/* ------------------------------------------------------------------ */
/* 常量与工具                                                          */
/* ------------------------------------------------------------------ */

const KP_MIN = 0.35;
const FOOT_KP_MIN = 0.3;
const TRACK_IOU_MATCH = 0.3;
const TRACK_MAX_AGE_MS = 2500;
const POSE_IOU_MATCH = 0.25;
const MAX_OBSERVATION_GAP_MS = 2000;
const WALK_SPEED = 0.25;
const EPS = 1e-6;

/* ---------------------------- 行为规则阈值 ---------------------------- */
/* 公开模型未在汽修现场训练/验证；行为规则默认关闭，以下阈值均保守取值。 */

/** 奔跑：EMA 中心速度阈值（归一化画面位移/秒），约 2× 步行阈值。 */
const RUN_SPEED = 0.5;
/** 睡岗：几乎静止的 EMA 中心速度上限（归一化/秒）。 */
const SLEEP_MAX_SPEED = 0.04;
/** 睡岗姿势：坐、蹲、弯腰。 */
const SLEEP_POSTURES: readonly Posture[] = ['sitting', 'crouching', 'bending'];
/** 攀爬：双腕须高于同侧肩部，最小高度差 = margin × box.h。 */
const CLIMB_SHOULDER_MARGIN = 0.03;
/** 攀爬：至少一腕须高于头部参考点，最小高度差 = margin × box.h。 */
const CLIMB_HEAD_MARGIN = 0.01;
/** 吸烟：手腕到鼻部的 box 相对距离上限（dx/box.w, dy/box.h 的欧氏距离）。 */
const SMOKE_HAND_DIST = 0.12;
/** 吸烟：手腕不得高于鼻部超过 0.02×box.h（手应在口鼻附近或略低）。 */
const SMOKE_HAND_ABOVE_NOSE = 0.02;
/** 吸烟：手腕不得低于鼻部超过 0.18×box.h。 */
const SMOKE_HAND_BELOW_NOSE = 0.18;
/** 吸烟：肘部弯曲角上限（度），排除手臂伸直靠近脸部的误判。 */
const SMOKE_ELBOW_MAX_DEG = 135;

/** 对外暴露的行为规则阈值快照（报告/测试用，避免魔法数字散落）。 */
export const BEHAVIOR_THRESHOLDS = {
  runSpeed: RUN_SPEED,
  sleepMaxSpeed: SLEEP_MAX_SPEED,
  sleepPostures: SLEEP_POSTURES,
  climbShoulderMargin: CLIMB_SHOULDER_MARGIN,
  climbHeadMargin: CLIMB_HEAD_MARGIN,
  smokeHandDistance: SMOKE_HAND_DIST,
  smokeElbowMaxDeg: SMOKE_ELBOW_MAX_DEG,
} as const;

/* ---------------------------- v1.2 扩展规则阈值 ---------------------------- */
/* 扩展规则默认关闭；车辆/人数/启发式阈值均保守取值，误报率需现场验证。 */

/** COCO 车辆检测标签（与 vision/yolo.ts 的 COCO_KEPT_CLASS_IDS 对齐）。 */
const VEHICLE_LABELS: readonly string[] = ['car', 'motorcycle', 'bus', 'truck'];
/** 车辆跟踪：IoU 匹配阈值。 */
const VEHICLE_TRACK_IOU_MATCH = 0.2;
/** 车辆跟踪：IoU 不足时允许按中心距离匹配的上限（归一化画面距离）。 */
const VEHICLE_CENTER_MATCH = 0.18;
/** 车辆轨迹最大未观测时长（毫秒）。 */
const VEHICLE_MAX_AGE_MS = 2500;
/** 行驶车辆判定：EMA 中心速度下限（归一化画面位移/秒）。静止/轻微抖动不触发。 */
const VEHICLE_MOVING_SPEED = 0.06;
/** 车辆速度 EMA 的旧值权重（0.5 = 新旧各半）。 */
const VEHICLE_SPEED_DECAY = 0.5;
const VEHICLE_MAX_SPEED = 4;

/** 人员 PPE 启发式证据标签 → 规则与正/负向。 */
type HeuristicRuleKey = 'goggles' | 'gloves' | 'mask';
const HEURISTIC_EVIDENCE_LABELS: Record<string, { key: HeuristicRuleKey; positive: boolean }> = {
  goggles: { key: 'goggles', positive: true },
  nogoggles: { key: 'goggles', positive: false },
  glove: { key: 'gloves', positive: true },
  noglove: { key: 'gloves', positive: false },
  mask: { key: 'mask', positive: true },
  nomask: { key: 'mask', positive: false },
};

/** 对外暴露的扩展规则阈值快照（报告/测试用，避免魔法数字散落）。 */
export const EXTENDED_THRESHOLDS = {
  vehicleMovingSpeed: VEHICLE_MOVING_SPEED,
  vehicleTrackIouMatch: VEHICLE_TRACK_IOU_MATCH,
  vehicleCenterMatch: VEHICLE_CENTER_MATCH,
  vehicleMaxAgeMs: VEHICLE_MAX_AGE_MS,
  /** 分析器对 goggles/gloves/mask 做缺失兜底所需的最小人物框高度（归一化）。 */
  heuristicMinPersonHeight: PPE_HEURISTIC_MIN_PERSON_HEIGHT,
  /** 未提供 params 时 occupancy/vehicle 的默认值（与 shared/defaults 一致）。 */
  defaultOccupancyLimit: DEFAULT_OCCUPANCY_LIMIT,
  defaultVehicleProximity: DEFAULT_VEHICLE_PROXIMITY,
} as const;

/** 某档位下可用的规则列表（支持矩阵来自 shared/defaults.ts，供 UI 标记“不可用”与测试）。 */
export function supportedRulesForProfile(profile: ModelProfile): RuleKey[] {
  return RULE_KEYS.filter((key) => isRuleSupportedByProfile(profile, key));
}

const HEAD_KP = [0, 1, 2, 3, 4];
const SHOULDER_KP = [5, 6];
const HIP_KP = [11, 12];
const KNEE_KP = [13, 14];
const ANKLE_KP = [15, 16];

interface RuleTimer {
  firstBadAt?: number;
  lastAlertAt?: number;
}

interface Track {
  id: number;
  box: NormalizedBox;
  lastSeen: number;
  prevCenter: NormalizedPoint;
  prevTs: number;
  speed: number;
  timers: Record<RuleKey, RuleTimer>;
}

interface VehicleTrack {
  id: number;
  label: string;
  box: NormalizedBox;
  lastSeen: number;
  prevCenter: NormalizedPoint;
  /** EMA 中心速度（归一化画面位移/秒） */
  speed: number;
}

/** 场景级规则（事件不带 trackId）：全局计时器与冷却独立于人员轨迹。 */
type SceneRuleKey = 'occupancy' | 'fire' | 'smoke';

interface HeuristicEvidenceBucket {
  positives: RawDetection[];
  negatives: RawDetection[];
}

type HeuristicBuckets = Record<HeuristicRuleKey, HeuristicEvidenceBucket>;

interface HeuristicResolution {
  state: PpeState;
  source: 'positive' | 'negative' | 'fallback' | 'none';
  score?: number;
}

interface Candidate {
  box: NormalizedBox;
  score: number;
  pose?: RawPose;
  /** 原始姿态存在但低于灵敏度阈值：可见性按未知处理，不走无姿态兜底 */
  lowPose?: boolean;
}

interface PpeBucket {
  hats: RawDetection[];
  nohats: RawDetection[];
  vests: RawDetection[];
  novests: RawDetection[];
}

export interface AnalyzerConfig {
  cameraId: string;
  cameraName: string;
  zones: Zone[];
  rules: RuleSettingsMap;
  sensitivity: Sensitivity;
  /**
   * 当前检测模型档位（对应 general.modelProfile）。缺省 standard。
   * - lite（无 pose）：自动跳过依赖姿态的规则（fall 与行为规则）；
   * - behavior（无 ppe）：跳过 helmet/vest，且不会把“没检出 PPE”当作缺失证据。
   * 主进程调用时请务必透传 config.general.modelProfile。
   */
  modelProfile?: ModelProfile;
}

export interface AnalyzeInput {
  raw: VisionFrameResult;
  now: number;
  config: AnalyzerConfig;
}

export interface AnalyzeOutput {
  persons: PersonAnalysis[];
  events: EventRecord[];
}

/* ------------------------------------------------------------------ */
/* 几何 / 姿态辅助                                                     */
/* ------------------------------------------------------------------ */

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function validBox(box: NormalizedBox | undefined): boolean {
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

function boxArea(box: NormalizedBox): number {
  return Math.max(0, box.w) * Math.max(0, box.h);
}

function intersectionArea(a: NormalizedBox, b: NormalizedBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
}

function iou(a: NormalizedBox, b: NormalizedBox): number {
  const inter = intersectionArea(a, b);
  if (inter <= 0) return 0;
  const union = boxArea(a) + boxArea(b) - inter;
  return union > 0 ? inter / union : 0;
}

function centerOf(box: NormalizedBox): NormalizedPoint {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

export function pointInPolygon(point: NormalizedPoint, polygon: NormalizedPoint[]): boolean {
  if (!polygon || polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersect = yi > point.y !== yj > point.y && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi + EPS) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function footPoint(box: NormalizedBox, pose?: RawPose): NormalizedPoint {
  if (pose && pose.keypoints.length >= 17) {
    const ankles = [pose.keypoints[15], pose.keypoints[16]].filter((k) => k && k.score >= FOOT_KP_MIN);
    if (ankles.length > 0) {
      return {
        x: clamp01(ankles.reduce((s, k) => s + k.x, 0) / ankles.length),
        y: clamp01(ankles.reduce((s, k) => s + k.y, 0) / ankles.length),
      };
    }
  }
  return { x: clamp01(box.x + box.w / 2), y: clamp01(box.y + box.h) };
}

function visible(kp: Keypoint | undefined, threshold = KP_MIN): boolean {
  return !!kp && Number.isFinite(kp.score) && kp.score >= threshold && Number.isFinite(kp.x) && Number.isFinite(kp.y);
}

function countVisible(kps: Keypoint[], indices: number[], threshold = KP_MIN): number {
  let n = 0;
  for (const i of indices) if (visible(kps[i], threshold)) n += 1;
  return n;
}

function midpointOf(kps: Keypoint[], indices: number[], threshold = KP_MIN): NormalizedPoint | null {
  const pts = indices.map((i) => kps[i]).filter((k) => visible(k, threshold));
  if (pts.length === 0) return null;
  return { x: pts.reduce((s, k) => s + k.x, 0) / pts.length, y: pts.reduce((s, k) => s + k.y, 0) / pts.length };
}

function angleAt(a: NormalizedPoint, b: NormalizedPoint, c: NormalizedPoint): number | null {
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const m1 = Math.hypot(v1x, v1y);
  const m2 = Math.hypot(v2x, v2y);
  if (m1 < EPS || m2 < EPS) return null;
  const cos = Math.min(1, Math.max(-1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

/**
 * 启发式姿态分类（公开模型无现场数据，输出仅用于提示与跌倒/车下规则）。
 * 优先保证“躺地”判定保守：躯干接近水平，且人体关键点/框也呈横向。
 */
export function classifyPosture(pose: RawPose | undefined, box: NormalizedBox, speed: number): Posture {
  if (!pose || pose.keypoints.length < 17) return 'unknown';
  const kps = pose.keypoints;
  const visiblePoints = kps.filter((k) => visible(k));
  if (visiblePoints.length < 4) return 'unknown';

  const shoulderMid = midpointOf(kps, SHOULDER_KP);
  const hipMid = midpointOf(kps, HIP_KP);
  if (!shoulderMid || !hipMid) return 'unknown';

  const torsoDx = hipMid.x - shoulderMid.x;
  const torsoDy = hipMid.y - shoulderMid.y;
  const torsoAngle = (Math.atan2(Math.abs(torsoDx), Math.abs(torsoDy)) * 180) / Math.PI;

  const xs = visiblePoints.map((k) => k.x);
  const ys = visiblePoints.map((k) => k.y);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);
  const aspect = box.w / Math.max(box.h, EPS);

  const lying = torsoAngle >= 55 && (aspect >= 0.9 || spanX >= spanY * 0.95);
  if (lying) return 'lying';

  const kneeAngles: number[] = [];
  for (const [hipIdx, kneeIdx, ankleIdx] of [
    [11, 13, 15],
    [12, 14, 16],
  ]) {
    if (visible(kps[hipIdx]) && visible(kps[kneeIdx]) && visible(kps[ankleIdx])) {
      const a = angleAt(kps[hipIdx], kps[kneeIdx], kps[ankleIdx]);
      if (a !== null) kneeAngles.push(a);
    }
  }
  const bentKnees = kneeAngles.filter((a) => a < 125).length;
  const ankleMid = midpointOf(kps, ANKLE_KP);
  const hipAnkleDrop = ankleMid ? ankleMid.y - hipMid.y : 0;
  const lowPosture = bentKnees > 0 && ankleMid !== null && hipAnkleDrop < box.h * 0.35;
  const veryLow = bentKnees > 0 && ankleMid !== null && hipAnkleDrop < box.h * 0.22;

  if (lowPosture) {
    // 深蹲/坐地：髋部很低；两者在单目画面中很难绝对区分，按姿态提示使用即可。
    return veryLow ? 'crouching' : 'sitting';
  }
  if (torsoAngle >= 25) return 'bending';
  return speed >= WALK_SPEED ? 'walking' : 'standing';
}

interface ClimbingEvidence {
  leftWristY: number;
  rightWristY: number;
  headY: number;
}

/**
 * 攀爬启发式：双腕可见且均高于同侧肩部（至少 CLIMB_SHOULDER_MARGIN×box.h），
 * 至少一腕高于头部参考点（≥2 个头关键点可见，平均 y 减 CLIMB_HEAD_MARGIN×box.h）。
 * 返回画面归一化坐标证据；不满足返回 null。
 */
function climbingEvidence(pose: RawPose, box: NormalizedBox): ClimbingEvidence | null {
  const kps = pose.keypoints;
  if (kps.length < 17) return null;
  if (!visible(kps[5]) || !visible(kps[6]) || !visible(kps[9]) || !visible(kps[10])) return null;
  const headPoints = HEAD_KP.map((index) => kps[index]).filter((kp) => visible(kp));
  if (headPoints.length < 2) return null;

  const headY = headPoints.reduce((sum, kp) => sum + kp.y, 0) / headPoints.length;
  const shoulderMargin = box.h * CLIMB_SHOULDER_MARGIN;
  const headMargin = box.h * CLIMB_HEAD_MARGIN;
  const leftWrist = kps[9];
  const rightWrist = kps[10];
  if (leftWrist.y > kps[5].y - shoulderMargin || rightWrist.y > kps[6].y - shoulderMargin) {
    return null;
  }
  if (Math.min(leftWrist.y, rightWrist.y) > headY - headMargin) return null;
  return { leftWristY: leftWrist.y, rightWristY: rightWrist.y, headY };
}

interface SmokingEvidence {
  hand: 'left' | 'right';
  distanceRatio: number;
  elbowAngle: number;
}

/**
 * 疑似吸烟启发式：鼻部可见，任一侧肩/肘/腕可见，手腕在口鼻附近
 * （box 相对欧氏距离 ≤ SMOKE_HAND_DIST，且不高于鼻部超过 0.02×box.h、不低于 0.18×box.h），
 * 且同侧肘角 ≤ SMOKE_ELBOW_MAX_DEG。返回证据或 null。
 */
function smokingEvidence(pose: RawPose, box: NormalizedBox): SmokingEvidence | null {
  const kps = pose.keypoints;
  if (kps.length < 17) return null;
  const nose = kps[0];
  if (!visible(nose)) return null;
  const boxW = Math.max(box.w, EPS);
  const boxH = Math.max(box.h, EPS);
  const sides: ReadonlyArray<{
    hand: 'left' | 'right';
    shoulder: number;
    elbow: number;
    wrist: number;
  }> = [
    { hand: 'left', shoulder: 5, elbow: 7, wrist: 9 },
    { hand: 'right', shoulder: 6, elbow: 8, wrist: 10 },
  ];

  let best: SmokingEvidence | null = null;
  for (const side of sides) {
    const shoulder = kps[side.shoulder];
    const elbow = kps[side.elbow];
    const wrist = kps[side.wrist];
    if (!visible(shoulder) || !visible(elbow) || !visible(wrist)) continue;
    // 手腕应在鼻部附近或略低（口/下巴位置），而不是高举过头顶。
    if (wrist.y < nose.y - boxH * SMOKE_HAND_ABOVE_NOSE) continue;
    if (wrist.y > nose.y + boxH * SMOKE_HAND_BELOW_NOSE) continue;
    const dx = (wrist.x - nose.x) / boxW;
    const dy = (wrist.y - nose.y) / boxH;
    const distanceRatio = Math.hypot(dx, dy);
    if (distanceRatio > SMOKE_HAND_DIST) continue;
    const elbowAngle = angleAt(shoulder, elbow, wrist);
    if (elbowAngle === null || elbowAngle > SMOKE_ELBOW_MAX_DEG) continue;
    if (!best || distanceRatio < best.distanceRatio) {
      best = { hand: side.hand, distanceRatio, elbowAngle };
    }
  }
  return best;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * 归一化框之间的“近似框间距”：两框最近边缘的欧氏距离（重叠/相接为 0）。
 * 车辆接近判定与测试共用。
 */
export function normalizedBoxGap(a: NormalizedBox, b: NormalizedBox): number {
  const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
  const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
  return Math.hypot(dx, dy);
}

/** occupancy.params.limit：缺省/非法回退默认值，夹取 1..50 并取整。 */
function occupancyLimitOf(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_OCCUPANCY_LIMIT;
  return Math.round(Math.min(OCCUPANCY_LIMIT_MAX, Math.max(OCCUPANCY_LIMIT_MIN, value)));
}

/** vehicle.params.proximity：缺省/非法回退默认值，夹取 0.01..0.30。 */
function vehicleProximityOf(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_VEHICLE_PROXIMITY;
  return Math.min(VEHICLE_PROXIMITY_MAX, Math.max(VEHICLE_PROXIMITY_MIN, value));
}

/**
 * PPE 启发式状态判定（goggles/gloves/mask 共用）：
 * - 规则未启用 / 当前档位不支持 / 人物过小 → unknown（不凭“无证据”判缺失）；
 * - 有达到灵敏度门限的正/负证据 → ok / missing（两者都有时负向分数不低 0.05 以上则判 missing，
 *   与既有 hat/nohat 规则口径一致）；
 * - 有证据但全部低于灵敏度门限 → unknown（不把“弱证据被过滤”当成缺失）；
 * - 完全没有证据 → 仅当人物足够大且面部/手部可见（canJudge）才兜底判 missing，否则 unknown。
 */
function resolveHeuristicState(
  enabled: boolean,
  supported: boolean,
  tooSmall: boolean,
  canJudge: boolean,
  threshold: number,
  bucket: HeuristicEvidenceBucket | undefined,
): HeuristicResolution {
  if (!enabled || !supported || tooSmall) return { state: 'unknown', source: 'none' };
  const positives = bucket?.positives ?? [];
  const negatives = bucket?.negatives ?? [];
  if (positives.length === 0 && negatives.length === 0) {
    return canJudge ? { state: 'missing', source: 'fallback' } : { state: 'unknown', source: 'none' };
  }
  const topPositive = highest(positives.filter((det) => det.score >= threshold));
  const topNegative = highest(negatives.filter((det) => det.score >= threshold));
  if (topPositive && topNegative) {
    if (topNegative.score >= topPositive.score - 0.05) {
      return { state: 'missing', source: 'negative', score: round3(topNegative.score) };
    }
    return { state: 'ok', source: 'positive', score: round3(topPositive.score) };
  }
  if (topNegative) return { state: 'missing', source: 'negative', score: round3(topNegative.score) };
  if (topPositive) return { state: 'ok', source: 'positive', score: round3(topPositive.score) };
  // 有证据但均低于当前灵敏度门限：证据不足，保持未知（不走缺失兜底）。
  return { state: 'unknown', source: 'none' };
}

const HEURISTIC_ITEM_LABELS: Record<HeuristicRuleKey, { item: string; region: string }> = {
  goggles: { item: '护目镜', region: '眼部区域未检测到护目镜覆盖' },
  gloves: { item: '手套', region: '手部未检测到手套覆盖' },
  mask: { item: '口罩', region: '下半脸未检测到口罩覆盖' },
};

function heuristicEventDetail(trackId: number, key: HeuristicRuleKey, res: HeuristicResolution): string {
  const labels = HEURISTIC_ITEM_LABELS[key];
  if (res.source === 'negative') {
    const scoreText = res.score === undefined ? '' : `（启发式分数 ${res.score.toFixed(2)}）`;
    return `人员 #${trackId}：${labels.region}${scoreText}`;
  }
  if (res.source === 'fallback') {
    return `人员 #${trackId}：人物足够大且${key === 'gloves' ? '手部' : '面部'}可见，但未获得${labels.item}证据（兜底判缺失）`;
  }
  return '';
}

function heuristicEventMeta(
  candidateScore: number,
  res: HeuristicResolution,
  threshold: number,
): EventRecord['meta'] {
  return {
    confidence: res.score ?? round3(candidateScore),
    ...(res.score !== undefined ? { heuristicScore: res.score } : {}),
    heuristicThreshold: threshold,
    heuristicSource: res.source,
  };
}

/* ------------------------------------------------------------------ */
/* 规则引擎                                                            */
/* ------------------------------------------------------------------ */

export class SafetyAnalyzer {
  private tracks = new Map<number, Track>();
  private nextTrackId = 1;
  private vehicleTracks = new Map<number, VehicleTrack>();
  private nextVehicleId = 1;
  /** 场景级规则全局计时（occupancy/fire/smoke），随 reset() 清空。 */
  private sceneTimers: Record<SceneRuleKey, RuleTimer> = { occupancy: {}, fire: {}, smoke: {} };

  /** 重置全部轨迹、车辆跟踪与场景级规则计时（切换画面源/清空事件时由主进程调用）。 */
  reset(): void {
    this.tracks.clear();
    this.nextTrackId = 1;
    this.vehicleTracks.clear();
    this.nextVehicleId = 1;
    this.sceneTimers = { occupancy: {}, fire: {}, smoke: {} };
  }

  /**
   * 车辆跟踪：IoU 优先、中心距离兜底的贪心匹配；速度按 EMA 估计（归一化画面位移/秒）。
   * 返回本帧匹配到的车辆轨迹（静止车辆也会返回，是否触发由规则判定）。
   */
  private updateVehicles(detections: RawDetection[], now: number, threshold: number): VehicleTrack[] {
    for (const [id, track] of this.vehicleTracks) {
      if (now - track.lastSeen > VEHICLE_MAX_AGE_MS) this.vehicleTracks.delete(id);
    }
    const candidates = detections
      .filter(
        (det) =>
          det.model === 'coco' &&
          VEHICLE_LABELS.includes(det.label) &&
          det.score >= threshold &&
          validBox(det.box),
      )
      .sort((a, b) => b.score - a.score);
    const used = new Set<number>();
    const active: VehicleTrack[] = [];
    for (const det of candidates) {
      const center = centerOf(det.box);
      let best: VehicleTrack | undefined;
      let bestMetric = 0;
      for (const track of this.vehicleTracks.values()) {
        if (used.has(track.id)) continue;
        const overlap = iou(track.box, det.box);
        const centerDistance = Math.hypot(center.x - track.prevCenter.x, center.y - track.prevCenter.y);
        let metric = 0;
        if (overlap >= VEHICLE_TRACK_IOU_MATCH) {
          metric = 1 + overlap;
        } else if (centerDistance <= VEHICLE_CENTER_MATCH) {
          metric = 0.5 + (1 - centerDistance / VEHICLE_CENTER_MATCH) * 0.4;
        }
        if (metric > bestMetric) {
          bestMetric = metric;
          best = track;
        }
      }
      let track: VehicleTrack;
      if (best) {
        track = best;
        const gapMs = now - track.lastSeen;
        if (gapMs > MAX_OBSERVATION_GAP_MS) {
          // 间隔过长：不把跨场景位移当速度。
          track.speed = 0;
        } else if (gapMs > 30) {
          const rawSpeed =
            Math.hypot(center.x - track.prevCenter.x, center.y - track.prevCenter.y) / (gapMs / 1000);
          track.speed = Math.min(
            VEHICLE_MAX_SPEED,
            track.speed * VEHICLE_SPEED_DECAY + rawSpeed * (1 - VEHICLE_SPEED_DECAY),
          );
        }
        track.label = det.label;
        track.box = det.box;
        track.prevCenter = center;
        track.lastSeen = now;
      } else {
        track = {
          id: this.nextVehicleId++,
          label: det.label,
          box: det.box,
          lastSeen: now,
          prevCenter: center,
          speed: 0,
        };
        this.vehicleTracks.set(track.id, track);
      }
      used.add(track.id);
      active.push(track);
    }
    return active;
  }

  analyze(input: AnalyzeInput): AnalyzeOutput {
    const { raw, now, config } = input;
    const thresholds = THRESHOLDS[config.sensitivity];
    const profile = normalizeModelProfile(config.modelProfile);
    const ppeAvailable = profileSupportsModel(profile, 'ppe');
    const poseAvailable = profileSupportsModel(profile, 'pose');

    // 清理超时轨迹（在匹配之前进行）
    for (const [id, track] of this.tracks) {
      if (now - track.lastSeen > TRACK_MAX_AGE_MS) this.tracks.delete(id);
    }

    const detections = raw.detections.filter((d) => validBox(d.box));
    // 档位未启用姿态/PPE 时，即使原始结果里混入了对应数据也不使用（避免档位与引擎不一致时误判）。
    const allPoses = poseAvailable
      ? raw.poses.filter((p) => validBox(p.box) && p.keypoints.length >= 17)
      : [];
    const poses = allPoses.filter((p) => p.score >= thresholds.pose);

    // 1) 人员候选：COCO person 优先；PPE 模型的 person 与姿态框作为兜底，按 IoU 去重。
    const candidates: Candidate[] = [];
    const addCandidate = (box: NormalizedBox, score: number): void => {
      if (candidates.some((c) => iou(c.box, box) >= 0.4)) return;
      candidates.push({ box, score });
    };

    const cocoPersons = detections.filter((d) => d.model === 'coco' && d.label === 'person' && d.score >= thresholds.person);
    const ppePersons = ppeAvailable
      ? detections.filter((d) => d.model === 'ppe' && d.label === 'person' && d.score >= thresholds.ppe)
      : [];
    for (const d of cocoPersons) addCandidate(d.box, d.score);
    for (const d of ppePersons) addCandidate(d.box, d.score);
    for (const p of poses) addCandidate(p.box, p.score);

    // 2) 为候选关联最佳姿态框；低于阈值的姿态只标记不可靠，不用于可见性兜底
    for (const c of candidates) {
      let best: RawPose | undefined;
      let bestIou = POSE_IOU_MATCH;
      for (const p of poses) {
        const score = iou(c.box, p.box);
        if (score > bestIou) {
          bestIou = score;
          best = p;
        }
      }
      c.pose = best;
      if (!best) {
        c.lowPose = allPoses.some((p) => p.score < thresholds.pose && iou(c.box, p.box) >= POSE_IOU_MATCH);
      }
    }

    // 3) IoU 贪心跟踪
    const candidateTrack: Array<{ cand: Candidate; track: Track; isNew: boolean }> = [];
    const usedTrackIds = new Set<number>();
    const ordered = [...candidates].sort((a, b) => b.score - a.score);
    for (const cand of ordered) {
      let bestTrack: Track | undefined;
      let bestIou = TRACK_IOU_MATCH;
      for (const track of this.tracks.values()) {
        if (usedTrackIds.has(track.id)) continue;
        const score = iou(track.box, cand.box);
        if (score > bestIou) {
          bestIou = score;
          bestTrack = track;
        }
      }
      let track: Track;
      let isNew = false;
      const center = centerOf(cand.box);
      if (bestTrack) {
        track = bestTrack;
        const gapMs = now - track.lastSeen;
        if (gapMs > MAX_OBSERVATION_GAP_MS) clearFirstBadTimers(track);
        const dt = gapMs / 1000;
        if (dt > 0.03) {
          const rawSpeed = Math.hypot(center.x - track.prevCenter.x, center.y - track.prevCenter.y) / dt;
          track.speed = Math.min(4, track.speed * 0.55 + rawSpeed * 0.45);
        }
        track.box = cand.box;
        track.prevCenter = center;
        track.lastSeen = now;
      } else {
        isNew = true;
        track = {
          id: this.nextTrackId++,
          box: cand.box,
          lastSeen: now,
          prevCenter: center,
          prevTs: now,
          speed: 0,
          timers: emptyTimers(),
        };
        this.tracks.set(track.id, track);
      }
      usedTrackIds.add(track.id);
      candidateTrack.push({ cand, track, isNew });
    }

    // 本帧未再检出的人员：连续计时中断（保留冷却时间 lastAlertAt）
    for (const track of this.tracks.values()) {
      if (!usedTrackIds.has(track.id)) clearFirstBadTimers(track);
    }

    // 4) PPE 检测归属：一个 PPE 框只归属于一个人员，避免多人重叠时共享
    const buckets = new Map<number, PpeBucket>();
    for (const { track } of candidateTrack) buckets.set(track.id, { hats: [], nohats: [], vests: [], novests: [] });
    for (const det of ppeAvailable ? detections : []) {
      if (det.model !== 'ppe' || !['hat', 'nohat', 'vest', 'novest'].includes(det.label)) continue;
      if (det.score < thresholds.ppe) continue;
      const center = centerOf(det.box);
      const isHead = det.label === 'hat' || det.label === 'nohat';
      let owner: number | null = null;
      let ownerArea = Infinity;
      for (const { track } of candidateTrack) {
        const b = track.box;
        const inside =
          center.x >= b.x - 0.02 && center.x <= b.x + b.w + 0.02 && center.y >= b.y - 0.02 && center.y <= b.y + b.h + 0.02;
        if (!inside) continue;
        const bandOk = isHead
          ? center.y <= b.y + b.h * 0.38
          : center.y >= b.y + b.h * 0.18 && center.y <= b.y + b.h * 0.98;
        if (!bandOk) continue;
        const area = boxArea(b);
        if (area < ownerArea) {
          ownerArea = area;
          owner = track.id;
        }
      }
      if (owner === null) continue;
      const bucket = buckets.get(owner)!;
      if (det.label === 'hat') bucket.hats.push(det);
      else if (det.label === 'nohat') bucket.nohats.push(det);
      else if (det.label === 'vest') bucket.vests.push(det);
      else bucket.novests.push(det);
    }

    // 5) 手机检测
    const phones = detections.filter((d) => d.model === 'coco' && d.label === 'cell phone' && d.score >= thresholds.phone);

    // 5.1) 车辆跟踪（车辆接近规则用；静止车辆不触发）
    const activeVehicles = this.updateVehicles(detections, now, thresholds.vehicle);

    // 5.2) 扩展启发式证据：goggles/gloves/mask 正/负证据按人员归属；fire/smoke 为场景证据
    const heuristicDetections = detections.filter((d) => d.model === 'heuristic' && validBox(d.box));
    const heuristicBuckets = new Map<number, HeuristicBuckets>();
    for (const { track } of candidateTrack) {
      heuristicBuckets.set(track.id, {
        goggles: { positives: [], negatives: [] },
        gloves: { positives: [], negatives: [] },
        mask: { positives: [], negatives: [] },
      });
    }
    for (const det of heuristicDetections) {
      const mapping = HEURISTIC_EVIDENCE_LABELS[det.label];
      if (!mapping) continue;
      const center = centerOf(det.box);
      const faceEvidence = mapping.key !== 'gloves';
      let owner: number | null = null;
      let ownerArea = Infinity;
      for (const { track } of candidateTrack) {
        const b = track.box;
        // 面部证据（眼带/下半脸）只在人框上半部归属，手部证据允许少量外扩（手可能伸出人框）。
        const margin = faceEvidence ? 0.03 : 0.08;
        if (center.x < b.x - margin || center.x > b.x + b.w + margin) continue;
        if (center.y < b.y - margin || center.y > b.y + b.h + margin) continue;
        if (faceEvidence && center.y > b.y + b.h * 0.5) continue;
        const area = boxArea(b);
        if (area < ownerArea) {
          ownerArea = area;
          owner = track.id;
        }
      }
      if (owner === null) continue;
      const buckets = heuristicBuckets.get(owner);
      if (!buckets) continue;
      if (mapping.positive) buckets[mapping.key].positives.push(det);
      else buckets[mapping.key].negatives.push(det);
    }
    const fireDetection = highest(
      heuristicDetections.filter((det) => det.label === 'fire' && det.score >= thresholds.heuristic),
    );
    const smokeDetection = highest(
      heuristicDetections.filter((det) => det.label === 'smoke' && det.score >= thresholds.heuristic),
    );
    const vehicleProximity = vehicleProximityOf(config.rules.vehicle?.params?.proximity);

    // 6) 逐人分析并驱动规则
    const events: EventRecord[] = [];
    const persons: PersonAnalysis[] = [];

    for (const { cand, track } of candidateTrack) {
      const box = track.box;
      const pose = cand.pose;
      const hasPose = !!pose && pose.keypoints.length >= 17;
      const tooSmall = box.h < MIN_PERSON_HEIGHT;

      // 可见性：有姿态时按关键点；无姿态时按完整入画且足够大做保守兜底
      let headVisible = false;
      let torsoVisible = false;
      if (hasPose && pose) {
        headVisible = countVisible(pose.keypoints, HEAD_KP) >= 2;
        torsoVisible = countVisible(pose.keypoints, SHOULDER_KP) >= 1 && countVisible(pose.keypoints, HIP_KP) >= 1;
      } else if (!cand.lowPose) {
        const fullyInside = box.x >= 0.02 && box.y >= 0.02 && box.x + box.w <= 0.98 && box.y + box.h <= 0.98;
        headVisible = fullyInside && box.h >= 0.15;
        torsoVisible = headVisible;
      }

      // PPE 状态（behavior 档没有 PPE 模型：一律 unknown，绝不把“无检测”当作缺失）
      let helmet: PersonAnalysis['helmet'] = 'unknown';
      let vest: PersonAnalysis['vest'] = 'unknown';
      if (!tooSmall && ppeAvailable) {
        const bucket = buckets.get(track.id)!;
        const topHat = highest(bucket.hats);
        const topNoHat = highest(bucket.nohats);
        if (topHat || topNoHat) {
          if (topHat && topNoHat) helmet = topNoHat.score >= topHat.score - 0.05 ? 'missing' : 'ok';
          else if (topNoHat) helmet = 'missing';
          else if (topHat) helmet = 'ok';
        } else {
          helmet = headVisible ? 'missing' : 'unknown';
        }

        const topVest = highest(bucket.vests);
        const topNoVest = highest(bucket.novests);
        if (topVest || topNoVest) {
          if (topVest && topNoVest) vest = topNoVest.score >= topVest.score - 0.05 ? 'missing' : 'ok';
          else if (topNoVest) vest = 'missing';
          else if (topVest) vest = 'ok';
        } else {
          vest = torsoVisible ? 'missing' : 'unknown';
        }
      }

      // 手机归属
      const phone = phones.some((d) => {
        const c = centerOf(d.box);
        return (
          c.x >= box.x - 0.04 &&
          c.x <= box.x + box.w + 0.04 &&
          c.y >= box.y - 0.06 &&
          c.y <= box.y + box.h + 0.06
        );
      });

      // 区域（脚点）
      const foot = footPoint(box, pose);
      const inZones: string[] = [];
      let restricted = false;
      let underCar = false;
      let restrictedZoneName: string | undefined;
      for (const zone of config.zones) {
        if (!zone.enabled || zone.points.length < 3) continue;
        if (!isScheduleActive(zone.schedule, now)) continue;
        if (pointInPolygon(foot, zone.points)) {
          inZones.push(zone.name);
          if (zone.kind === 'restricted') {
            restricted = true;
            if (!restrictedZoneName) restrictedZoneName = zone.name;
          } else if (zone.kind === 'undercar') {
            underCar = true;
          }
        }
      }

      // 姿态
      const posture: Posture =
        !tooSmall && hasPose && pose ? classifyPosture(pose, box, track.speed) : 'unknown';

      // 行为规则证据（启发式、默认关闭；依赖姿态/轨迹/手机/区域数据）
      const runningBad =
        hasPose && !tooSmall && posture === 'walking' && track.speed >= RUN_SPEED;
      const sleepingBad =
        hasPose &&
        !tooSmall &&
        !phone &&
        !underCar &&
        track.speed <= SLEEP_MAX_SPEED &&
        SLEEP_POSTURES.includes(posture);
      const climbingEv =
        hasPose &&
        pose &&
        !tooSmall &&
        !underCar &&
        posture !== 'lying' &&
        posture !== 'sitting' &&
        posture !== 'crouching'
          ? climbingEvidence(pose, box)
          : null;
      const smokingEv =
        hasPose && pose && !tooSmall && !phone && !underCar && posture !== 'lying'
          ? smokingEvidence(pose, box)
          : null;

      // 扩展 PPE 启发式（goggles/gloves/mask，默认关闭）：
      // 证据来自 worker 的局部覆盖统计；无证据时仅在人物足够大且面部/手部可见时兜底判缺失。
      // 面部“可见”还要求能由双耳或双眼估计面部尺度（与 worker 侧判定一致），
      // 否则只凭零散关键点无法判断佩戴与否，保持 unknown。
      const kp = hasPose && pose ? pose.keypoints : undefined;
      const faceScaleKnown =
        !!kp && (countVisible(kp, [3, 4]) >= 2 || countVisible(kp, [1, 2]) >= 2);
      const faceJudgeBase =
        !!kp &&
        faceScaleKnown &&
        !tooSmall &&
        box.h >= PPE_HEURISTIC_MIN_PERSON_HEIGHT &&
        countVisible(kp, HEAD_KP) >= 2;
      const canJudgeGoggles = faceJudgeBase && countVisible(kp!, [1, 2]) >= 1;
      const canJudgeMask = faceJudgeBase && visible(kp![0]);
      const canJudgeGloves =
        !!kp &&
        !tooSmall &&
        box.h >= PPE_HEURISTIC_MIN_PERSON_HEIGHT &&
        (visible(kp[9]) || visible(kp[10]));
      const heuristicBucket = heuristicBuckets.get(track.id);
      const gogglesRes = resolveHeuristicState(
        config.rules.goggles.enabled,
        isRuleSupportedByProfile(profile, 'goggles'),
        tooSmall,
        canJudgeGoggles,
        thresholds.heuristic,
        heuristicBucket?.goggles,
      );
      const glovesRes = resolveHeuristicState(
        config.rules.gloves.enabled,
        isRuleSupportedByProfile(profile, 'gloves'),
        tooSmall,
        canJudgeGloves,
        thresholds.heuristic,
        heuristicBucket?.gloves,
      );
      const maskRes = resolveHeuristicState(
        config.rules.mask.enabled,
        isRuleSupportedByProfile(profile, 'mask'),
        tooSmall,
        canJudgeMask,
        thresholds.heuristic,
        heuristicBucket?.mask,
      );

      // 车辆接近：仅“行驶中”车辆（EMA 速度达到阈值）参与，取与本人框最近的间距。
      let nearVehicle: { vehicle: VehicleTrack; gap: number } | null = null;
      for (const vehicle of activeVehicles) {
        if (vehicle.speed < VEHICLE_MOVING_SPEED) continue;
        const gap = normalizedBoxGap(box, vehicle.box);
        if (gap > vehicleProximity) continue;
        if (!nearVehicle || gap < nearVehicle.gap) nearVehicle = { vehicle, gap };
      }

      persons.push({
        trackId: track.id,
        box,
        score: cand.score,
        ...(hasPose && pose ? { keypoints: pose.keypoints } : {}),
        posture,
        helmet,
        vest,
        goggles: gogglesRes.state,
        gloves: glovesRes.state,
        mask: maskRes.state,
        phone,
        restricted,
        underCar,
        inZones,
      });

      // 规则计时与事件
      const trigger = (
        key: RuleKey,
        bad: boolean,
        detail: string,
        message?: string,
        meta?: EventRecord['meta'],
      ): void => {
        const setting = config.rules[key];
        const timer = track.timers[key];
        // 规则需同时满足：启用、当前模型档位支持、处于生效时段、条件成立。
        // 任一不满足都清空确认计时（保留 lastAlertAt 冷却），避免跨时段/跨档位累计。
        if (
          !setting.enabled ||
          !isRuleSupportedByProfile(profile, key) ||
          !isScheduleActive(setting.schedule, now) ||
          !bad
        ) {
          delete timer.firstBadAt;
          return;
        }
        if (timer.firstBadAt === undefined) timer.firstBadAt = now;
        const held = now - timer.firstBadAt;
        const cooled = timer.lastAlertAt === undefined || now - timer.lastAlertAt >= setting.cooldownSec * 1000;
        if (held >= setting.confirmSec * 1000 && cooled) {
          timer.lastAlertAt = now;
          const metaInfo = RULE_META[key];
          events.push({
            id: `evt-${now}-${randomUUID().slice(0, 8)}`,
            type: key,
            severity: metaInfo.severity,
            cameraId: config.cameraId,
            cameraName: config.cameraName,
            trackId: track.id,
            startedAt: timer.firstBadAt,
            triggeredAt: now,
            title: metaInfo.label,
            message: message ?? metaInfo.speech,
            detail,
            ...(meta ? { meta } : {}),
            reviewStatus: 'open',
          });
        }
      };

      trigger(
        'helmet',
        helmet === 'missing',
        helmet === 'missing'
          ? `人员 #${track.id}：头部可见，未检测到安全帽`
          : '',
        RULE_META.helmet.speech,
        { confidence: cand.score },
      );
      trigger(
        'vest',
        vest === 'missing',
        vest === 'missing' ? `人员 #${track.id}：躯干可见，未检测到反光背心` : '',
        RULE_META.vest.speech,
        { confidence: cand.score },
      );
      trigger(
        'goggles',
        gogglesRes.state === 'missing',
        gogglesRes.state === 'missing' ? heuristicEventDetail(track.id, 'goggles', gogglesRes) : '',
        RULE_META.goggles.speech,
        gogglesRes.state === 'missing'
          ? heuristicEventMeta(cand.score, gogglesRes, thresholds.heuristic)
          : undefined,
      );
      trigger(
        'gloves',
        glovesRes.state === 'missing',
        glovesRes.state === 'missing' ? heuristicEventDetail(track.id, 'gloves', glovesRes) : '',
        RULE_META.gloves.speech,
        glovesRes.state === 'missing'
          ? heuristicEventMeta(cand.score, glovesRes, thresholds.heuristic)
          : undefined,
      );
      trigger(
        'mask',
        maskRes.state === 'missing',
        maskRes.state === 'missing' ? heuristicEventDetail(track.id, 'mask', maskRes) : '',
        RULE_META.mask.speech,
        maskRes.state === 'missing' ? heuristicEventMeta(cand.score, maskRes, thresholds.heuristic) : undefined,
      );
      trigger(
        'fall',
        posture === 'lying' && !underCar,
        posture === 'lying' && !underCar ? `人员 #${track.id}：姿态判定为躺地，疑似跌倒` : '',
        RULE_META.fall.speech,
      );
      trigger(
        'phone',
        phone && !tooSmall,
        phone && !tooSmall ? `人员 #${track.id}：检测到手机位于人员附近` : '',
        RULE_META.phone.speech,
      );
      trigger(
        'zone',
        restricted && !tooSmall,
        restricted
          ? `人员 #${track.id}：进入禁区${restrictedZoneName ? `「${restrictedZoneName}」` : ''}`
          : '',
        restrictedZoneName ? `检测到人员进入禁区「${restrictedZoneName}」，请立即离开` : RULE_META.zone.speech,
        restrictedZoneName ? { zoneName: restrictedZoneName, zoneKind: 'restricted' } : undefined,
      );

      // 行为规则（默认关闭；判断依据与阈值见文件顶部常量）
      const postureLabel = POSTURE_LABELS[posture] ?? posture;
      trigger(
        'running',
        runningBad,
        runningBad
          ? `人员 #${track.id}：持续快速移动（估速 ${track.speed.toFixed(2)} 归一化位移/秒，阈值 ${RUN_SPEED}）`
          : '',
        undefined,
        runningBad
          ? {
              confidence: cand.score,
              posture,
              speed: round3(track.speed),
              threshold: RUN_SPEED,
            }
          : undefined,
      );
      trigger(
        'sleeping',
        sleepingBad,
        sleepingBad
          ? `人员 #${track.id}：持续保持${postureLabel}且基本静止（估速 ${track.speed.toFixed(2)}，未检测到手机）`
          : '',
        undefined,
        sleepingBad
          ? {
              confidence: cand.score,
              posture,
              speed: round3(track.speed),
              threshold: SLEEP_MAX_SPEED,
              phone: false,
            }
          : undefined,
      );
      trigger(
        'climbing',
        climbingEv !== null,
        climbingEv
          ? `人员 #${track.id}：双腕高于肩部并上探至头部以上（左腕 y=${climbingEv.leftWristY.toFixed(2)}，右腕 y=${climbingEv.rightWristY.toFixed(2)}，头部 y=${climbingEv.headY.toFixed(2)}）`
          : '',
        undefined,
        climbingEv
          ? {
              confidence: cand.score,
              posture,
              leftWristY: round3(climbingEv.leftWristY),
              rightWristY: round3(climbingEv.rightWristY),
              headY: round3(climbingEv.headY),
            }
          : undefined,
      );
      trigger(
        'smoking',
        smokingEv !== null,
        smokingEv
          ? `人员 #${track.id}：${smokingEv.hand === 'left' ? '左' : '右'}手靠近口鼻且未检测到手机，疑似吸烟`
          : '',
        undefined,
        smokingEv
          ? {
              confidence: cand.score,
              posture,
              hand: smokingEv.hand,
              distanceRatio: round3(smokingEv.distanceRatio),
              elbowAngle: Math.round(smokingEv.elbowAngle),
              phone: false,
            }
          : undefined,
      );
      trigger(
        'vehicle',
        nearVehicle !== null,
        nearVehicle
          ? `人员 #${track.id}：行驶车辆（${nearVehicle.vehicle.label}）接近，近似框间距 ${nearVehicle.gap.toFixed(3)}（阈值 ${vehicleProximity}），车辆估速 ${nearVehicle.vehicle.speed.toFixed(2)} 归一化位移/秒`
          : '',
        RULE_META.vehicle.speech,
        nearVehicle
          ? {
              confidence: cand.score,
              vehicleType: nearVehicle.vehicle.label,
              gap: round3(nearVehicle.gap),
              speed: round3(nearVehicle.vehicle.speed),
              proximity: round3(vehicleProximity),
              vehicleTrackId: nearVehicle.vehicle.id,
            }
          : undefined,
      );
    }

    // 7) 场景级规则（occupancy / fire / smoke）：全局计时与冷却；事件不带 trackId。
    const triggerScene = (
      key: SceneRuleKey,
      bad: boolean,
      detail: string,
      meta?: EventRecord['meta'],
    ): void => {
      const setting = config.rules[key];
      const timer = this.sceneTimers[key];
      // 与人员级规则同口径：未启用 / 档位不支持 / 时段外 / 条件不成立都清空确认计时（保留冷却）。
      if (
        !setting.enabled ||
        !isRuleSupportedByProfile(profile, key) ||
        !isScheduleActive(setting.schedule, now) ||
        !bad
      ) {
        delete timer.firstBadAt;
        return;
      }
      if (timer.firstBadAt === undefined) timer.firstBadAt = now;
      const held = now - timer.firstBadAt;
      const cooled = timer.lastAlertAt === undefined || now - timer.lastAlertAt >= setting.cooldownSec * 1000;
      if (held >= setting.confirmSec * 1000 && cooled) {
        timer.lastAlertAt = now;
        const metaInfo = RULE_META[key];
        events.push({
          id: `evt-${now}-${randomUUID().slice(0, 8)}`,
          type: key,
          severity: metaInfo.severity,
          cameraId: config.cameraId,
          cameraName: config.cameraName,
          // 场景级事件不带 trackId（occupancy/fire/smoke）
          startedAt: timer.firstBadAt,
          triggeredAt: now,
          title: metaInfo.label,
          message: metaInfo.speech,
          detail,
          ...(meta ? { meta } : {}),
          reviewStatus: 'open',
        });
      }
    };

    // 人数超限：只统计本帧活跃且高度达到 MIN_PERSON_HEIGHT 的人员轨迹；全画面计数，不做 count zone。
    const activePersonTracks = candidateTrack.filter(({ track }) => track.box.h >= MIN_PERSON_HEIGHT);
    const occupancyCount = activePersonTracks.length;
    const occupancyLimit = occupancyLimitOf(config.rules.occupancy?.params?.limit);
    const occupancyBad = occupancyCount > occupancyLimit;
    triggerScene(
      'occupancy',
      occupancyBad,
      occupancyBad
        ? `当前画面满足最小尺寸的活跃人员 ${occupancyCount} 人，超过上限 ${occupancyLimit} 人`
        : '',
      occupancyBad
        ? {
            count: occupancyCount,
            limit: occupancyLimit,
            trackIds: activePersonTracks.map(({ track }) => track.id),
          }
        : undefined,
    );

    // 火焰/烟雾：仅采信分数达到当前灵敏度门限（THRESHOLDS.heuristic）的启发式证据。
    if (fireDetection) {
      triggerScene(
        'fire',
        true,
        `启发式火焰候选分数 ${fireDetection.score.toFixed(2)}（门限 ${thresholds.heuristic.toFixed(2)}）`,
        {
          confidence: round3(fireDetection.score),
          threshold: thresholds.heuristic,
          box: fireDetection.box,
        },
      );
    } else {
      triggerScene('fire', false, '');
    }
    if (smokeDetection) {
      triggerScene(
        'smoke',
        true,
        `启发式烟雾候选分数 ${smokeDetection.score.toFixed(2)}（门限 ${thresholds.heuristic.toFixed(2)}）`,
        {
          confidence: round3(smokeDetection.score),
          threshold: thresholds.heuristic,
          box: smokeDetection.box,
        },
      );
    } else {
      triggerScene('smoke', false, '');
    }

    // 8) 清理本帧没有匹配上的超时轨迹（保留给下一帧匹配）
    for (const [id, track] of this.tracks) {
      if (now - track.lastSeen > TRACK_MAX_AGE_MS) this.tracks.delete(id);
    }

    // 保持输出稳定：按人员位置从上到下、从左到右排序
    persons.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);

    return { persons, events };
  }
}

function highest(list: RawDetection[]): RawDetection | undefined {
  let best: RawDetection | undefined;
  for (const d of list) if (!best || d.score > best.score) best = d;
  return best;
}

function emptyTimers(): Record<RuleKey, RuleTimer> {
  return Object.fromEntries(RULE_KEYS.map((k) => [k, {}])) as Record<RuleKey, RuleTimer>;
}

function clearFirstBadTimers(track: Track): void {
  for (const key of RULE_KEYS) delete track.timers[key].firstBadAt;
}
