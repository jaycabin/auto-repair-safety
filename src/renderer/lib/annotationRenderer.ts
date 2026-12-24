import type {
  Keypoint,
  NormalizedBox,
  NormalizedPoint,
  PersonAnalysis,
  Zone,
  ZoneKind,
} from '../../shared/types';
import { formatDateTime } from './format';
import { polygonCentroid } from './demoScene';
import {
  SKELETON_EDGES,
  TONE_COLOR,
  mergeSceneBoxes,
  personFlags,
  personStatus,
  personTone,
  type SceneDetectionBox,
  type SceneHint,
  type Tone,
} from './overlayModel';

/**
 * 标注视频的 Canvas 渲染器。
 *
 * 输入：原始画面（视频帧 / 演示画布 / RTSP 图片）+ 当前检测数据（persons、zones、
 * 最近场景提示、可选骨架）+ 摄像机/时间水印。所有归一化坐标按画面原始宽高比例
 * 换算为像素；与 LiveOverlay 共用 overlayModel 的配色和标签口径。
 *
 * 该模块只使用 Canvas 2D API，不采集麦克风/音频。纯数据模型（buildAnnotationModel）
 * 不依赖 DOM，可在 Node 中单元测试；drawAnnotationFrame 仅在浏览器/Electron 中调用。
 */

export interface AnnotationHud {
  cameraName?: string;
  sourceLabel?: string;
  /** 注入时间，便于测试；缺省由调用方传入当前时间 */
  timestamp?: number;
  appName?: string;
}

export interface AnnotationFrameData {
  width: number;
  height: number;
  persons: PersonAnalysis[];
  zones: Zone[];
  /** 逐帧场景框（t6）：优先绘制；缺省时回退到 sceneHints 的事件框 */
  sceneBoxes?: SceneDetectionBox[];
  sceneHints?: SceneHint[];
  showSkeleton?: boolean;
  /** 人员轨迹 → 额外标签（例如车辆接近），与 LiveOverlay 口径一致 */
  personExtraFlags?: Record<number, string[]>;
  hud?: AnnotationHud;
}

export interface PixelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PixelLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface AnnotationZoneModel {
  id: string;
  name: string;
  kind: ZoneKind;
  enabled: boolean;
  points: NormalizedPoint[];
  color: string;
  fill: string;
  label: { x: number; y: number };
}

export interface AnnotationPersonModel {
  trackId: number;
  box: PixelBox;
  tone: Tone;
  color: string;
  flags: string[];
  status: string | null;
  skeletonEdges: PixelLine[];
  skeletonJoints: Array<{ x: number; y: number }>;
  label: string;
  labelAbove: boolean;
}

export interface AnnotationSceneModel {
  id: string;
  type: SceneHint['type'];
  label: string;
  text: string;
  color: string;
  /** 有框（fire/smoke/vehicle 可选）时绘制；occupancy 无框 */
  box?: PixelBox;
}

export interface AnnotationModel {
  width: number;
  height: number;
  scale: number;
  zones: AnnotationZoneModel[];
  scenes: AnnotationSceneModel[];
  persons: AnnotationPersonModel[];
  /** 顶部右侧的场景提示条（occupancy 等无框提示也有） */
  sceneChips: string[];
  hud: { text: string; sub?: string } | null;
}

const SCENE_COLOR: Record<SceneHint['type'], string> = {
  fire: '#ff9e88',
  smoke: '#d7ddd7',
  vehicle: '#f0cc7e',
  occupancy: '#ff9e88',
};

const ZONE_COLOR: Record<ZoneKind, { stroke: string; fill: string }> = {
  restricted: { stroke: '#ff9e88', fill: 'rgba(255, 158, 136, 0.12)' },
  undercar: { stroke: '#a9cae2', fill: 'rgba(169, 202, 226, 0.12)' },
};

/** 与 CSS 字号比例一致的绘制缩放（720p 基准） */
export function annotationScale(height: number): number {
  const safe = Number.isFinite(height) && height > 0 ? height : 720;
  return Math.min(3, Math.max(0.5, safe / 720));
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** 归一化框 → 像素框；与 LiveOverlay 一样按画面宽高换算，保证比例一致 */
export function boxToPixels(box: NormalizedBox, width: number, height: number): PixelBox {
  const x = clamp01(box.x) * width;
  const y = clamp01(box.y) * height;
  return {
    x,
    y,
    w: Math.min(width - x, clamp01(box.w) * width),
    h: Math.min(height - y, clamp01(box.h) * height),
  };
}

function buildSkeleton(
  keypoints: Keypoint[] | undefined,
  width: number,
  height: number,
): { edges: PixelLine[]; joints: Array<{ x: number; y: number }> } {
  const edges: PixelLine[] = [];
  const joints: Array<{ x: number; y: number }> = [];
  if (!keypoints || keypoints.length < 17) return { edges, joints };
  const valid = (index: number): Keypoint | null => {
    const point = keypoints[index];
    if (!point || point.score < 0.25) return null;
    return point;
  };
  for (const [a, b] of SKELETON_EDGES) {
    const pa = valid(a);
    const pb = valid(b);
    if (!pa || !pb) continue;
    edges.push({
      x1: clamp01(pa.x) * width,
      y1: clamp01(pa.y) * height,
      x2: clamp01(pb.x) * width,
      y2: clamp01(pb.y) * height,
    });
  }
  for (let index = 0; index < 17; index += 1) {
    const point = valid(index);
    if (!point) continue;
    joints.push({ x: clamp01(point.x) * width, y: clamp01(point.y) * height });
  }
  return { edges, joints };
}

/** 纯函数：把检测数据转换为像素绘制模型（不依赖 Canvas/DOM） */
export function buildAnnotationModel(input: AnnotationFrameData): AnnotationModel {
  const width = Math.round(
    Number.isFinite(input.width) && input.width >= 2 ? input.width : 1280,
  );
  const height = Math.round(
    Number.isFinite(input.height) && input.height >= 2 ? input.height : 720,
  );
  const scale = annotationScale(height);
  const extraFlags = input.personExtraFlags ?? {};

  const zones: AnnotationZoneModel[] = (input.zones ?? [])
    .filter((zone) => zone && Array.isArray(zone.points) && zone.points.length >= 3)
    .map((zone) => {
      const points = zone.points.map((point) => ({
        x: clamp01(point.x),
        y: clamp01(point.y),
      }));
      const centroid = polygonCentroid(points);
      const palette = ZONE_COLOR[zone.kind] ?? ZONE_COLOR.restricted;
      return {
        id: zone.id,
        name: zone.name,
        kind: zone.kind,
        enabled: zone.enabled !== false,
        points,
        color: palette.stroke,
        fill: palette.fill,
        label: {
          x: Math.round(centroid.x * width * 100) / 100,
          y: Math.round(centroid.y * height * 100) / 100,
        },
      };
    });

  const scenes: AnnotationSceneModel[] = mergeSceneBoxes(input.sceneBoxes, input.sceneHints).map(
    (item) => ({
      id: item.id,
      type: item.type,
      label: item.title,
      text: item.text,
      color: item.color || SCENE_COLOR[item.type] || '#f0cc7e',
      box: boxToPixels(item.box, width, height),
    }),
  );
  const sceneChips: string[] = [];
  for (const hint of input.sceneHints ?? []) {
    if (!hint) continue;
    sceneChips.push(hint.text ? `${hint.label} · ${hint.text}` : hint.label);
  }

  const persons: AnnotationPersonModel[] = (input.persons ?? []).map((person) => {
    const flags = personFlags(person, extraFlags[person.trackId] ?? []);
    const tone = personTone(person, extraFlags[person.trackId] ?? []);
    const box = boxToPixels(person.box, width, height);
    const skeleton = input.showSkeleton
      ? buildSkeleton(person.keypoints, width, height)
      : { edges: [], joints: [] };
    const status = personStatus(person, extraFlags[person.trackId] ?? []);
    const label = status ? `#${person.trackId} ${status}` : `#${person.trackId}`;
    return {
      trackId: person.trackId,
      box,
      tone,
      color: TONE_COLOR[tone],
      flags,
      status,
      skeletonEdges: skeleton.edges,
      skeletonJoints: skeleton.joints,
      label,
      labelAbove: box.y > 34 * scale,
    };
  });

  let hud: AnnotationModel['hud'] = null;
  const hudInput = input.hud;
  if (hudInput) {
    const time = formatDateTime(hudInput.timestamp ?? Date.now());
    const parts = [hudInput.appName ?? '安修卫士'];
    if (hudInput.cameraName) parts.push(hudInput.cameraName);
    if (hudInput.sourceLabel) parts.push(hudInput.sourceLabel);
    hud = { text: parts.join(' · '), sub: time };
  }

  return { width, height, scale, zones, scenes, persons, sceneChips, hud };
}

/* ------------------------------------------------------------------ */
/* Canvas 绘制                                                         */
/* ------------------------------------------------------------------ */

const FONT_STACK =
  '"Public Sans", "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", sans-serif';

interface ChipOptions {
  fontSize: number;
  color?: string;
  accent?: string;
  weight?: number;
  align?: 'left' | 'right';
  maxWidth: number;
  canvasWidth: number;
}

interface ChipRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

/** 绘制深色半透明标签块，返回实际占用矩形；用于人员/区域/场景/水印 */
function drawChip(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  options: ChipOptions,
): ChipRect {
  const { fontSize, color = '#f4f2e9', accent, weight = 600, align = 'left' } = options;
  ctx.save();
  ctx.font = `${weight} ${fontSize}px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const padX = Math.round(fontSize * 0.55);
  const height = Math.round(fontSize * 1.7);
  const safeX = Math.max(0, Math.min(x, options.canvasWidth - 8));
  const available = Math.max(40, Math.min(options.maxWidth, options.canvasWidth - safeX - 4));
  const shown = fitText(ctx, text, Math.max(20, available - padX * 2 - (accent ? 3 : 0)));
  const width = Math.min(
    options.canvasWidth - safeX - 4,
    Math.ceil(ctx.measureText(shown).width) + padX * 2 + (accent ? 3 : 0),
  );
  const left = align === 'right' ? Math.max(4, safeX - width) : safeX;
  const top = Math.max(4, y);

  ctx.fillStyle = 'rgba(12, 16, 13, 0.82)';
  roundRectPath(ctx, left, top, width, height, Math.round(fontSize * 0.25));
  ctx.fill();
  if (accent) {
    ctx.fillStyle = accent;
    roundRectPath(ctx, left, top, Math.max(2, Math.round(fontSize * 0.18)), height, 1);
    ctx.fill();
  }
  ctx.fillStyle = color;
  ctx.fillText(shown, left + padX + (accent ? 3 : 0), top + height / 2 + 0.5);
  ctx.restore();
  return { x: left, y: top, w: width, h: height };
}

function measureChipHeight(fontSize: number): number {
  return Math.round(fontSize * 1.7);
}

/**
 * 把原始画面与标注绘制到同一画布。source 可为 HTMLVideoElement、HTMLImageElement
 * 或演示画布；按目标尺寸拉伸到整幅画面（坐标均为归一化值，因此与原始画面一致）。
 */
export function drawAnnotationFrame(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  input: AnnotationFrameData,
): void {
  const model = buildAnnotationModel(input);
  const { width, height, scale } = model;
  const fontSize = Math.max(11, Math.round(13 * scale));
  const smallFont = Math.max(10, Math.round(11 * scale));
  const chipGap = Math.round(5 * scale);
  const border = Math.max(1.5, 2 * scale);

  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);

  /* 区域多边形 */
  for (const zone of model.zones) {
    ctx.save();
    ctx.globalAlpha = zone.enabled ? 1 : 0.35;
    ctx.beginPath();
    zone.points.forEach((point, index) => {
      const px = clamp01(point.x) * width;
      const py = clamp01(point.y) * height;
      if (index === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = zone.fill;
    ctx.fill();
    ctx.strokeStyle = zone.color;
    ctx.lineWidth = Math.max(1.2, 1.6 * scale);
    ctx.setLineDash(zone.kind === 'restricted' ? [7 * scale, 5 * scale] : [4 * scale, 6 * scale]);
    ctx.stroke();
    ctx.setLineDash([]);
    drawChip(ctx, zone.enabled ? zone.name : `${zone.name}（停用）`, zone.label.x, zone.label.y, {
      fontSize: smallFont,
      color: '#f4f2e9',
      accent: zone.color,
      weight: 550,
      maxWidth: 260 * scale,
      canvasWidth: width,
    });
    ctx.restore();
  }

  /* 场景框（火焰/烟雾/可选车辆框） */
  for (const scene of model.scenes) {
    if (!scene.box) continue;
    ctx.save();
    ctx.strokeStyle = scene.color;
    ctx.lineWidth = border;
    ctx.setLineDash([9 * scale, 6 * scale]);
    ctx.strokeRect(scene.box.x, scene.box.y, scene.box.w, scene.box.h);
    ctx.setLineDash([]);
    drawChip(ctx, `${scene.label}${scene.text ? ` · ${scene.text}` : ''}`, scene.box.x, scene.box.y - measureChipHeight(fontSize) - 4, {
      fontSize,
      color: '#f4f2e9',
      accent: scene.color,
      maxWidth: 340 * scale,
      canvasWidth: width,
    });
    ctx.restore();
  }

  /* 人员框、骨架、精简标签 */
  for (const person of model.persons) {
    const { box } = person;
    ctx.save();
    if (person.skeletonEdges.length > 0) {
      ctx.strokeStyle = person.color;
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = Math.max(1.2, 1.4 * scale);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const edge of person.skeletonEdges) {
        ctx.moveTo(edge.x1, edge.y1);
        ctx.lineTo(edge.x2, edge.y2);
      }
      ctx.stroke();
      ctx.fillStyle = person.color;
      ctx.globalAlpha = 0.85;
      for (const joint of person.skeletonJoints) {
        ctx.beginPath();
        ctx.arc(joint.x, joint.y, Math.max(1.6, 2.4 * scale), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    ctx.strokeStyle = person.color;
    ctx.lineWidth = border;
    if (person.tone === 'unknown') ctx.setLineDash([4 * scale, 4 * scale]);
    ctx.strokeRect(box.x, box.y, box.w, box.h);
    ctx.setLineDash([]);

    // 角标强化识别（与 LiveOverlay 的 person-corner 对应）
    const corner = Math.min(18 * scale, Math.max(6, Math.min(box.w, box.h) * 0.28));
    ctx.lineWidth = Math.max(2, 2.8 * scale);
    ctx.beginPath();
    ctx.moveTo(box.x, box.y + corner);
    ctx.lineTo(box.x, box.y);
    ctx.lineTo(box.x + corner, box.y);
    ctx.moveTo(box.x + box.w - corner, box.y + box.h);
    ctx.lineTo(box.x + box.w, box.y + box.h);
    ctx.lineTo(box.x + box.w, box.y + box.h - corner);
    ctx.stroke();

    const labelY = person.labelAbove
      ? box.y - measureChipHeight(fontSize) - 4
      : Math.min(height - measureChipHeight(fontSize) - 4, box.y + box.h + 4);
    drawChip(ctx, person.label, box.x, labelY, {
      fontSize,
      color: '#f4f2e9',
      accent: person.color,
      weight: 600,
      maxWidth: 360 * scale,
      canvasWidth: width,
    });
    ctx.restore();
  }

  /* 顶部水印（左）+ 场景提示条（右） */
  if (model.hud) {
    const timeText = model.hud.sub ?? '';
    drawChip(ctx, model.hud.text, Math.round(10 * scale), Math.round(10 * scale), {
      fontSize: smallFont,
      color: '#f4f2e9',
      weight: 600,
      maxWidth: 460 * scale,
      canvasWidth: width,
    });
    if (timeText) {
      drawChip(ctx, timeText, Math.round(10 * scale), Math.round(10 * scale) + measureChipHeight(smallFont) + chipGap, {
        fontSize: smallFont,
        color: 'rgba(244, 242, 233, 0.82)',
        weight: 500,
        maxWidth: 300 * scale,
        canvasWidth: width,
      });
    }
  }

  let chipY = Math.round(10 * scale);
  for (const text of model.sceneChips) {
    const anchorX = width - Math.round(10 * scale);
    const rect = drawChip(ctx, text, anchorX, chipY, {
      fontSize: smallFont,
      color: '#f4f2e9',
      accent: '#ff9e88',
      align: 'right',
      maxWidth: 380 * scale,
      canvasWidth: width,
    });
    chipY = rect.y + rect.h + chipGap;
    if (chipY > height - 40) break;
  }

  ctx.restore();
}
