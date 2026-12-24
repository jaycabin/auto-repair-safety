import { RULE_META } from '../../shared/defaults';
import type {
  EventRecord,
  NormalizedBox,
  PersonAnalysis,
  RuleKey,
  SceneBoxDetection,
  Severity,
} from '../../shared/types';

/**
 * 实时叠加层（LiveOverlay）、标注 Canvas 渲染器与事件详情共用的派生模型。
 * 所有函数都是纯函数：无 DOM、无 Canvas 依赖，可在 Node 单元测试中直接断言。
 */

export type Tone = 'ok' | 'warn' | 'low' | 'danger' | 'unknown';

/** 与 styles/live.css 中的 --tone-* 保持一致；Canvas 渲染器使用同一套颜色 */
export const TONE_COLOR: Record<Tone, string> = {
  ok: '#8fd9b5',
  warn: '#f0cc7e',
  low: '#a9cae2',
  danger: '#ff9e88',
  unknown: '#b9c0bb',
};

/** 与 LiveOverlay 相同的 17 点骨架连接顺序 */
export const SKELETON_EDGES: Array<[number, number]> = [
  [0, 1],
  [0, 2],
  [1, 3],
  [2, 4],
  [0, 5],
  [0, 6],
  [5, 6],
  [5, 7],
  [7, 9],
  [6, 8],
  [8, 10],
  [5, 11],
  [6, 12],
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
];

/* ------------------------------------------------------------------ */
/* 人员标签 / 状态配色                                                  */
/* ------------------------------------------------------------------ */

/**
 * 人员标签：基础规则 + v1.2 扩展 PPE（护目镜/手套/口罩）的缺失提示。
 * 额外标签用于车辆接近等由事件派生的提示（与 PersonAnalysis 字段解耦）。
 */
export function personFlags(person: PersonAnalysis, extraFlags: string[] = []): string[] {
  const flags: string[] = [];
  if (person.restricted) flags.push('进入禁区');
  if (person.posture === 'lying') flags.push('疑似跌倒');
  if (person.phone) flags.push('使用手机');
  if (person.helmet === 'missing') flags.push('未戴安全帽');
  if (person.vest === 'missing') flags.push('未穿反光背心');
  if (person.goggles === 'missing') flags.push('未戴护目镜');
  if (person.gloves === 'missing') flags.push('未戴手套');
  if (person.mask === 'missing') flags.push('未戴口罩');
  for (const flag of extraFlags) {
    if (typeof flag === 'string' && flag && !flags.includes(flag)) flags.push(flag);
  }
  return flags;
}

/**
 * 人员框颜色：
 * - 跌倒/禁区/车辆接近 → danger；
 * - 安全帽/背心/护目镜/手套/口罩缺失 → warn；
 * - 手机 → low；
 * - 仅基础字段无法判定 → unknown（扩展字段 unknown 不单独降级，避免默认关闭时全屏"无法判定"）。
 */
export function personTone(person: PersonAnalysis, extraFlags: string[] = []): Tone {
  if (person.posture === 'lying' || person.restricted || extraFlags.length > 0) return 'danger';
  if (
    person.helmet === 'missing' ||
    person.vest === 'missing' ||
    person.goggles === 'missing' ||
    person.gloves === 'missing' ||
    person.mask === 'missing'
  ) {
    return 'warn';
  }
  if (person.phone) return 'low';
  if (person.helmet === 'unknown' || person.vest === 'unknown' || person.posture === 'unknown') {
    return 'unknown';
  }
  return 'ok';
}

/** 紧凑标签文案：最多展示 3 条；无缺失时仅在基础字段无法判定时显示"无法判定" */
export function personStatus(person: PersonAnalysis, extraFlags: string[] = []): string | null {
  const flags = personFlags(person, extraFlags);
  if (flags.length > 0) return flags.slice(0, 3).join(' · ');
  if (
    person.helmet === 'unknown' ||
    person.vest === 'unknown' ||
    person.posture === 'unknown'
  ) {
    return '无法判定';
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 场景事件 → 实时提示（最近窗口）                                      */
/* ------------------------------------------------------------------ */

export type SceneHintType = 'occupancy' | 'vehicle' | 'fire' | 'smoke';

/** 参与实时场景提示的规则（按固定顺序展示，保证界面稳定） */
export const SCENE_HINT_KEYS: SceneHintType[] = ['occupancy', 'vehicle', 'fire', 'smoke'];

/** 场景提示在画面上的保留时长（毫秒）；仅用于提示，不改变事件与复核状态 */
export const SCENE_HINT_WINDOW_MS = 8000;

export const VEHICLE_TYPE_LABEL: Record<string, string> = {
  car: '轿车',
  motorcycle: '摩托车',
  bus: '客车',
  truck: '货车',
};

export interface SceneHint {
  /** 来源事件 id（同一规则在窗口内只保留最新一条） */
  id: string;
  type: SceneHintType;
  /** 规则短标签，例如"火焰" */
  label: string;
  title: string;
  severity: Severity;
  /** 精简事实，例如"候选分数 0.72" */
  text: string;
  /** 可选的框（fire/smoke 来自 meta.box；vehicle 来自可选的 meta.vehicleBox） */
  box?: NormalizedBox;
  /** 仅 vehicle 事件携带人员轨迹 */
  trackId?: number;
  triggeredAt: number;
}

export interface LiveHints {
  sceneHints: SceneHint[];
  /** 人员轨迹 → 额外标签（车辆接近）；供 LiveOverlay 与标注 Canvas 共用 */
  personExtraFlags: Record<number, string[]>;
}

/**
 * 逐帧场景框（t6 共享契约 `DetectResult.sceneBoxes`）。
 * kind 为规则类别；label 为原始检测类别（car/motorcycle/bus/truck 或 fire/smoke）；
 * score 为原始 0..1 分数。别名保持渲染层内命名简短，结构与共享契约一致。
 */
export type SceneDetectionBox = SceneBoxDetection;

/** 统一后的可绘制场景框：优先使用逐帧检测框，事件派生框作为兜底 */
export interface LiveSceneBox {
  id: string;
  type: 'vehicle' | 'fire' | 'smoke';
  /** 精简标题：车辆 / 火焰 / 烟雾 */
  title: string;
  /** 精简事实：车辆类型或候选分数 */
  text: string;
  color: string;
  box: NormalizedBox;
}

const SCENE_BOX_COLOR: Record<LiveSceneBox['type'], string> = {
  vehicle: '#f0cc7e',
  fire: '#ff9e88',
  smoke: '#d7ddd7',
};

/** 校验来自主进程/worker 的逐帧场景框数组；非法项静默丢弃 */
export function normalizeSceneBoxes(input: unknown): SceneDetectionBox[] {
  if (!Array.isArray(input)) return [];
  const out: SceneDetectionBox[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<SceneDetectionBox>;
    if (!raw.kind || !['vehicle', 'fire', 'smoke'].includes(raw.kind)) continue;
    const box = normalizeBox(raw.box);
    if (!box) continue;
    const score = finiteNumber(raw.score);
    out.push({
      kind: raw.kind,
      label: typeof raw.label === 'string' ? raw.label : raw.kind,
      score: score == null ? 0 : Math.min(1, Math.max(0, score)),
      box,
    });
  }
  return out;
}

function sceneBoxTitle(kind: LiveSceneBox['type'], label: string): { title: string; text: string } {
  if (kind === 'vehicle') {
    return { title: '车辆', text: VEHICLE_TYPE_LABEL[label] ?? (label || '车辆') };
  }
  // fire/smoke 的原始 label 固定为 'fire'/'smoke'，不直接展示；精简事实使用分数
  return { title: kind === 'fire' ? '火焰' : '烟雾', text: '' };
}

/**
 * 合并逐帧检测框与事件派生框：
 * - 逐帧检测框按 kind 全部保留（可同时出现多辆车）；
 * - 事件框只在同一类别没有逐帧框时兜底（t6 上线前/短暂丢帧时仍可看到火焰烟雾框）。
 */
export function mergeSceneBoxes(
  sceneBoxes: SceneDetectionBox[] | undefined,
  sceneHints: SceneHint[] = [],
): LiveSceneBox[] {
  const out: LiveSceneBox[] = [];
  const kinds = new Set<LiveSceneBox['type']>();
  for (const raw of sceneBoxes ?? []) {
    if (!raw || !['vehicle', 'fire', 'smoke'].includes(raw.kind)) continue;
    const box = normalizeBox(raw.box);
    if (!box) continue;
    const { title, text } = sceneBoxTitle(raw.kind, typeof raw.label === 'string' ? raw.label : '');
    const score = finiteNumber(raw.score);
    out.push({
      id: `scene-${raw.kind}-${out.length}`,
      type: raw.kind,
      title,
      text: text || (score != null ? score.toFixed(2) : ''),
      color: SCENE_BOX_COLOR[raw.kind],
      box,
    });
    kinds.add(raw.kind);
  }
  for (const hint of sceneHints) {
    if (!hint || hint.type === 'occupancy' || !hint.box) continue;
    if (kinds.has(hint.type)) continue;
    const box = normalizeBox(hint.box);
    if (!box) continue;
    out.push({
      id: hint.id,
      type: hint.type,
      title: hint.label,
      text: hint.text,
      color: SCENE_BOX_COLOR[hint.type],
      box,
    });
  }
  return out;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 校验并夹取归一化框；宽高为 0 或非法时返回 undefined */
export function normalizeBox(input: unknown): NormalizedBox | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Partial<NormalizedBox>;
  const x = finiteNumber(raw.x);
  const y = finiteNumber(raw.y);
  const w = finiteNumber(raw.w);
  const h = finiteNumber(raw.h);
  if (x == null || y == null || w == null || h == null) return undefined;
  if (w <= 0 || h <= 0) return undefined;
  const nx = Math.min(1, Math.max(0, x));
  const ny = Math.min(1, Math.max(0, y));
  const round6 = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;
  return {
    x: round6(nx),
    y: round6(ny),
    w: round6(Math.min(1 - nx, Math.max(0, w))),
    h: round6(Math.min(1 - ny, Math.max(0, h))),
  };
}

function sceneHintText(type: SceneHintType, meta: EventRecord['meta']): string {
  const m = meta ?? {};
  const parts: string[] = [];
  if (type === 'occupancy') {
    const count = finiteNumber(m.count);
    const limit = finiteNumber(m.limit);
    if (count != null) parts.push(`当前 ${Math.round(count)} 人`);
    if (limit != null) parts.push(`上限 ${Math.round(limit)} 人`);
  } else if (type === 'vehicle') {
    if (typeof m.vehicleType === 'string' && m.vehicleType) {
      parts.push(VEHICLE_TYPE_LABEL[m.vehicleType] ?? m.vehicleType);
    }
    const gap = finiteNumber(m.gap);
    if (gap != null) parts.push(`间距 ${gap.toFixed(3)}`);
    const speed = finiteNumber(m.speed);
    if (speed != null) parts.push(`车速 ${speed.toFixed(2)}`);
  } else {
    const confidence = finiteNumber(m.confidence);
    if (confidence != null) parts.push(`候选分数 ${confidence.toFixed(2)}`);
  }
  return parts.join(' · ');
}

function isSceneHintType(type: RuleKey | string): type is SceneHintType {
  return (SCENE_HINT_KEYS as string[]).includes(type);
}

/**
 * 从事件库派生最近窗口内的场景提示与人员附加标签。
 * - fire/smoke 的框取事件 meta.box（T2 仅在触发时记录，故提示会随窗口过期）；
 * - vehicle 的车辆框取可选 meta.vehicleBox（真实后端当前未提供，demo mock 会写入）；
 *   真实模式无框时仍显示"车辆接近"人员标签与场景提示；
 * - occupancy 只有计数提示，不画框。
 */
export function deriveLiveHints(
  events: EventRecord[],
  now: number = Date.now(),
  windowMs: number = SCENE_HINT_WINDOW_MS,
): LiveHints {
  const empty: LiveHints = { sceneHints: [], personExtraFlags: {} };
  if (!Array.isArray(events) || events.length === 0 || !(windowMs > 0)) return empty;

  const hintByType = new Map<SceneHintType, SceneHint>();
  const flagsByTrack: Record<number, string[]> = {};

  for (const event of events) {
    if (!event || typeof event.type !== 'string') continue;
    const triggeredAt = finiteNumber(event.triggeredAt);
    if (triggeredAt == null) continue;
    const age = now - triggeredAt;
    // 允许 500ms 的时钟偏差，但不展示未来过远的事件
    if (age < -500 || age > windowMs) continue;

    if (event.type === 'vehicle') {
      if (typeof event.trackId === 'number' && Number.isFinite(event.trackId)) {
        const list = flagsByTrack[event.trackId] ?? [];
        if (!list.includes('车辆接近')) list.push('车辆接近');
        flagsByTrack[event.trackId] = list;
      }
    }

    if (!isSceneHintType(event.type)) continue;
    const metaInfo = RULE_META[event.type];
    const meta = event.meta ?? {};
    let box: NormalizedBox | undefined;
    if (event.type === 'fire' || event.type === 'smoke') {
      box = normalizeBox(meta.box);
    } else if (event.type === 'vehicle') {
      box = normalizeBox(meta.vehicleBox);
    }
    const hint: SceneHint = {
      id: event.id,
      type: event.type,
      label: metaInfo?.shortLabel ?? metaInfo?.label ?? event.type,
      title: metaInfo?.label ?? event.type,
      severity: event.severity ?? metaInfo?.severity ?? 'medium',
      text: sceneHintText(event.type, meta),
      ...(box ? { box } : {}),
      ...(event.type === 'vehicle' && typeof event.trackId === 'number'
        ? { trackId: event.trackId }
        : {}),
      triggeredAt,
    };
    const existing = hintByType.get(event.type);
    if (!existing || hint.triggeredAt > existing.triggeredAt) {
      hintByType.set(event.type, hint);
    }
  }

  const order = new Map<string, number>(SCENE_HINT_KEYS.map((key, index) => [key, index]));
  const sceneHints = [...hintByType.values()].sort(
    (a, b) => (order.get(a.type) ?? 0) - (order.get(b.type) ?? 0),
  );

  return { sceneHints, personExtraFlags: flagsByTrack };
}

/** 仅取场景提示（LiveOverlay / Canvas 都使用同一结果） */
export function deriveSceneHints(
  events: EventRecord[],
  now: number = Date.now(),
  windowMs: number = SCENE_HINT_WINDOW_MS,
): SceneHint[] {
  return deriveLiveHints(events, now, windowMs).sceneHints;
}

/* ------------------------------------------------------------------ */
/* 事件展示辅助（scene 级事件不显示"人员 #N"）                           */
/* ------------------------------------------------------------------ */

export function isSceneRule(type: RuleKey): boolean {
  return RULE_META[type]?.scope === 'scene';
}

/** 事件列表/详情中的人员标签；场景级事件或无 trackId 时返回 null */
export function eventTrackTag(event: Pick<EventRecord, 'type' | 'trackId'>): string | null {
  if (isSceneRule(event.type)) return null;
  if (typeof event.trackId !== 'number' || !Number.isFinite(event.trackId)) return null;
  return `人员 #${event.trackId}`;
}

export interface EventMetaFact {
  label: string;
  value: string;
}

function formatMetaNumber(value: unknown, digits = 2): string | null {
  const n = finiteNumber(value);
  return n == null ? null : n.toFixed(digits);
}

/**
 * v1.2 扩展规则的关键证据字段，用于事件详情与复核参考。
 * 只展示事件 meta 中真实存在的字段；旧事件返回空数组。
 */
export function eventMetaFacts(event: Pick<EventRecord, 'type' | 'meta'>): EventMetaFact[] {
  const meta = event.meta ?? {};
  const facts: EventMetaFact[] = [];
  const push = (label: string, value: string | null): void => {
    if (value) facts.push({ label, value });
  };

  if (event.type === 'occupancy') {
    const count = formatMetaNumber(meta.count, 0);
    push('当前人数', count == null ? null : `${count} 人`);
    const limit = formatMetaNumber(meta.limit, 0);
    push('人数上限', limit == null ? null : `${limit} 人`);
    if (Array.isArray(meta.trackIds)) {
      const ids = meta.trackIds
        .filter((id): id is number => typeof id === 'number' && Number.isFinite(id))
        .slice(0, 12)
        .map((id) => `#${id}`);
      push('画面人员', ids.length ? ids.join(' ') : null);
    }
  } else if (event.type === 'vehicle') {
    const type = meta.vehicleType;
    push('车辆类型', typeof type === 'string' && type ? VEHICLE_TYPE_LABEL[type] ?? type : null);
    push('近似框间距', formatMetaNumber(meta.gap, 3));
    push('接近阈值', formatMetaNumber(meta.proximity, 3));
    push('车辆估速', formatMetaNumber(meta.speed, 2));
    const vehicleId = formatMetaNumber(meta.vehicleTrackId, 0);
    push('车辆轨迹', vehicleId == null ? null : `#${vehicleId}`);
  } else if (event.type === 'fire' || event.type === 'smoke') {
    const score = formatMetaNumber(meta.confidence ?? meta.heuristicScore, 2);
    push('候选分数', score);
    push('判定阈值', formatMetaNumber(meta.threshold ?? meta.heuristicThreshold, 2));
  } else if (event.type === 'goggles' || event.type === 'gloves' || event.type === 'mask') {
    push('证据分数', formatMetaNumber(meta.heuristicScore, 2));
    push('判定阈值', formatMetaNumber(meta.heuristicThreshold, 2));
    const source = meta.heuristicSource;
    if (source === 'fallback') push('判定来源', '可见但无证据（兜底判缺失）');
    else if (source === 'negative') push('判定来源', '负向证据（未见覆盖）');
    else if (source === 'positive') push('判定来源', '正向证据');
  }

  return facts;
}
