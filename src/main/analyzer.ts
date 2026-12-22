import { randomUUID } from 'node:crypto';
import type {
  EventRecord,
  Keypoint,
  NormalizedBox,
  NormalizedPoint,
  PersonAnalysis,
  Posture,
  RawDetection,
  RawPose,
  RuleKey,
  RuleSettingsMap,
  Sensitivity,
  VisionFrameResult,
  Zone,
} from '../shared/types';
import { MIN_PERSON_HEIGHT, RULE_META, RULE_KEYS, THRESHOLDS } from '../shared/defaults';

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

/* ------------------------------------------------------------------ */
/* 规则引擎                                                            */
/* ------------------------------------------------------------------ */

export class SafetyAnalyzer {
  private tracks = new Map<number, Track>();
  private nextTrackId = 1;

  reset(): void {
    this.tracks.clear();
    this.nextTrackId = 1;
  }

  analyze(input: AnalyzeInput): AnalyzeOutput {
    const { raw, now, config } = input;
    const thresholds = THRESHOLDS[config.sensitivity];

    // 清理超时轨迹（在匹配之前进行）
    for (const [id, track] of this.tracks) {
      if (now - track.lastSeen > TRACK_MAX_AGE_MS) this.tracks.delete(id);
    }

    const detections = raw.detections.filter((d) => validBox(d.box));
    const allPoses = raw.poses.filter((p) => validBox(p.box) && p.keypoints.length >= 17);
    const poses = allPoses.filter((p) => p.score >= thresholds.pose);

    // 1) 人员候选：COCO person 优先；PPE 模型的 person 与姿态框作为兜底，按 IoU 去重。
    const candidates: Candidate[] = [];
    const addCandidate = (box: NormalizedBox, score: number): void => {
      if (candidates.some((c) => iou(c.box, box) >= 0.4)) return;
      candidates.push({ box, score });
    };

    const cocoPersons = detections.filter((d) => d.model === 'coco' && d.label === 'person' && d.score >= thresholds.person);
    const ppePersons = detections.filter((d) => d.model === 'ppe' && d.label === 'person' && d.score >= thresholds.ppe);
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
    for (const det of detections) {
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

      // PPE 状态
      let helmet: PersonAnalysis['helmet'] = 'unknown';
      let vest: PersonAnalysis['vest'] = 'unknown';
      if (!tooSmall) {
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

      persons.push({
        trackId: track.id,
        box,
        score: cand.score,
        ...(hasPose && pose ? { keypoints: pose.keypoints } : {}),
        posture,
        helmet,
        vest,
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
        if (!setting.enabled || !bad) {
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
    }

    // 7) 清理本帧没有匹配上的超时轨迹（保留给下一帧匹配）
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
