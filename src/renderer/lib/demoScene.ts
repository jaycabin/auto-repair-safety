import type {
  Keypoint,
  NormalizedBox,
  NormalizedPoint,
  PpeState,
  Posture,
  Zone,
} from '../../shared/types';

/**
 * 演示模式（无 Electron API / 无摄像头）使用的合成车间画面与模拟人员。
 * 场景与 mock 检测结果共用同一套人员定义，因此无摄像头时叠加层也能与画面大致对齐。
 * 仅在浏览器演示模式下被实时监控与 mock API 引用，真实 Electron 模式不会绘制该场景。
 */

export const DEMO_W = 1280;
export const DEMO_H = 720;

export interface DemoActor {
  trackId: number;
  box: NormalizedBox;
  score: number;
  posture: Posture;
  helmet: PpeState;
  vest: PpeState;
  /** v1.2 扩展 PPE：演示数据与 mock 检测结果共用；unknown 不显示缺失标签 */
  goggles: PpeState;
  gloves: PpeState;
  mask: PpeState;
  phone: boolean;
  restricted: boolean;
  underCar: boolean;
  inZones: string[];
  keypoints: Keypoint[];
  hasHelmet: boolean;
  hasVest: boolean;
  hasGoggles: boolean;
  hasGloves: boolean;
  hasMask: boolean;
  phase: number;
}

export function pointInPolygon(point: NormalizedPoint, polygon: NormalizedPoint[]): boolean {
  if (!polygon || polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersect =
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi || Number.EPSILON) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function polygonCentroid(points: NormalizedPoint[]): NormalizedPoint {
  if (!points.length) return { x: 0.5, y: 0.5 };
  let sx = 0;
  let sy = 0;
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    const cross = p.x * q.y - q.x * p.y;
    area += cross;
    sx += (p.x + q.x) * cross;
    sy += (p.y + q.y) * cross;
  }
  if (Math.abs(area) < 1e-9) {
    const avg = points.reduce(
      (acc, p) => ({ x: acc.x + p.x / points.length, y: acc.y + p.y / points.length }),
      { x: 0, y: 0 },
    );
    return avg;
  }
  const factor = 1 / (3 * area);
  return { x: sx * factor, y: sy * factor };
}

function kp(x: number, y: number, score = 0.93): Keypoint {
  return {
    x: Math.min(1, Math.max(0, x)),
    y: Math.min(1, Math.max(0, y)),
    score,
  };
}

/** 生成与盒子/姿态大致匹配的 17 个 COCO 关键点，供演示模式的可选骨架叠加使用 */
function buildKeypoints(box: NormalizedBox, posture: Posture, phone: boolean): Keypoint[] {
  const { x, y, w, h } = box;
  const cx = x + w / 2;
  if (posture === 'lying') {
    const hx = x + w * 0.08;
    const hy = y + h * 0.42;
    const sy = y + h * 0.46;
    const dy = h * 0.2;
    return [
      kp(hx + w * 0.04, hy, 0.91),
      kp(hx + w * 0.05, hy - dy * 0.35),
      kp(hx + w * 0.05, hy + dy * 0.35),
      kp(hx, hy - dy * 0.55),
      kp(hx, hy + dy * 0.55),
      kp(x + w * 0.27, sy - dy, 0.94),
      kp(x + w * 0.27, sy + dy, 0.94),
      kp(x + w * 0.33, sy - dy * 1.3, 0.9),
      kp(x + w * 0.33, sy + dy * 1.4, 0.9),
      kp(x + w * 0.38, sy - dy * 1.4, 0.86),
      kp(x + w * 0.38, sy + dy * 1.5, 0.86),
      kp(x + w * 0.56, sy - dy * 0.8, 0.93),
      kp(x + w * 0.56, sy + dy * 0.8, 0.93),
      kp(x + w * 0.74, sy - dy * 0.9, 0.9),
      kp(x + w * 0.74, sy + dy * 0.9, 0.9),
      kp(x + w * 0.9, sy - dy * 0.7, 0.87),
      kp(x + w * 0.9, sy + dy * 0.7, 0.87),
    ];
  }

  const crouch = posture === 'crouching';
  const headY = y + h * (crouch ? 0.12 : 0.09);
  const shoulderY = y + h * (crouch ? 0.29 : 0.22);
  const hipY = y + h * (crouch ? 0.61 : 0.52);
  const kneeY = y + h * (crouch ? 0.76 : 0.74);
  const ankleY = y + h * 0.95;
  const shoulderSpread = w * (crouch ? 0.26 : 0.23);
  const hipSpread = w * 0.16;
  const elbowY = y + h * (crouch ? 0.52 : 0.4);
  const wristY = y + h * (crouch ? 0.58 : 0.56);
  const rightWrist = phone
    ? { x: cx + w * 0.22, y: headY + h * 0.03 }
    : { x: cx + w * 0.3, y: wristY };
  return [
    kp(cx, headY, 0.96),
    kp(cx - w * 0.07, headY - h * 0.015),
    kp(cx + w * 0.07, headY - h * 0.015),
    kp(cx - w * 0.16, headY),
    kp(cx + w * 0.16, headY),
    kp(cx - shoulderSpread, shoulderY, 0.95),
    kp(cx + shoulderSpread, shoulderY, 0.95),
    kp(cx - w * (crouch ? 0.32 : 0.3), elbowY, 0.92),
    kp(cx + w * (crouch ? 0.32 : 0.3), elbowY, 0.92),
    kp(cx - w * (crouch ? 0.26 : 0.3), wristY, 0.88),
    kp(rightWrist.x, rightWrist.y, 0.88),
    kp(cx - hipSpread, hipY, 0.94),
    kp(cx + hipSpread, hipY, 0.94),
    kp(cx - w * (crouch ? 0.3 : 0.17), kneeY, 0.92),
    kp(cx + w * (crouch ? 0.3 : 0.17), kneeY, 0.92),
    kp(cx - w * (crouch ? 0.27 : 0.15), ankleY, 0.9),
    kp(cx + w * (crouch ? 0.27 : 0.15), ankleY, 0.9),
  ];
}

function footPoint(box: NormalizedBox, posture: Posture): NormalizedPoint {
  if (posture === 'lying') {
    return { x: box.x + box.w * 0.55, y: box.y + box.h * 0.8 };
  }
  return { x: box.x + box.w * 0.5, y: box.y + box.h * 0.95 };
}

/**
 * 根据时间生成演示人员。12–36 秒区间会出现一名躺地人员（演示疑似跌倒）；
 * 如果存在已启用的禁区，会有一名人员站在禁区形心附近（演示禁区闯入）。
 */
export function getDemoActors(nowMs: number, zones: Zone[]): DemoActor[] {
  const cycle = ((nowMs % 40000) + 40000) % 40000 / 1000;
  const walk = Math.sin(nowMs / 380);
  const breathe = Math.sin(nowMs / 560);
  const enabledZones = (zones ?? []).filter((z) => z.enabled !== false && z.points.length >= 3);
  const restrictedZone = enabledZones.find((z) => z.kind === 'restricted');

  const actors: DemoActor[] = [];

  const push = (
    partial: Omit<
      DemoActor,
      | 'restricted'
      | 'underCar'
      | 'inZones'
      | 'keypoints'
      | 'hasHelmet'
      | 'hasVest'
      | 'hasGoggles'
      | 'hasGloves'
      | 'hasMask'
    >,
  ) => {
    const feet = footPoint(partial.box, partial.posture);
    const hits = enabledZones.filter((zone) => pointInPolygon(feet, zone.points));
    actors.push({
      ...partial,
      restricted: hits.some((zone) => zone.kind === 'restricted'),
      underCar: hits.some((zone) => zone.kind === 'undercar'),
      inZones: hits.map((zone) => zone.name),
      hasHelmet: partial.helmet === 'ok',
      hasVest: partial.vest === 'ok',
      hasGoggles: partial.goggles === 'ok',
      hasGloves: partial.gloves === 'ok',
      hasMask: partial.mask === 'ok',
      keypoints: buildKeypoints(partial.box, partial.posture, partial.phone),
    });
  };

  // 12 号：左侧行走，未佩戴安全帽（中优先级 · 演示）
  push({
    trackId: 12,
    box: { x: 0.13 + walk * 0.007, y: 0.32 + Math.abs(walk) * 0.006, w: 0.115, h: 0.38 },
    score: 0.93,
    posture: 'walking',
    helmet: 'missing',
    vest: 'ok',
    goggles: 'missing',
    gloves: 'ok',
    mask: 'ok',
    phone: false,
    phase: 0.4,
  });

  // 27 号：车头前方站立，反光背心缺失（中优先级 · 演示）
  push({
    trackId: 27,
    box: { x: 0.435, y: 0.52 + breathe * 0.004, w: 0.115, h: 0.38 },
    score: 0.95,
    posture: 'standing',
    helmet: 'ok',
    vest: 'missing',
    goggles: 'ok',
    gloves: 'missing',
    mask: 'missing',
    phone: false,
    phase: 1.7,
  });

  // 35 号：右侧蹲姿，未佩戴安全帽/背心并使用手机（低优先级 · 演示）
  push({
    trackId: 35,
    box: { x: 0.675, y: 0.36 + Math.sin(nowMs / 460 + 1.1) * 0.004, w: 0.115, h: 0.34 },
    score: 0.89,
    posture: 'crouching',
    helmet: 'missing',
    vest: 'missing',
    goggles: 'missing',
    gloves: 'missing',
    mask: 'missing',
    phone: true,
    phase: 2.6,
  });

  // 41 号：12–36 秒出现的躺地人员（高优先级 · 疑似跌倒）
  if (cycle >= 12 && cycle < 36) {
    push({
      trackId: 41,
      box: { x: 0.1, y: 0.74 + Math.sin(nowMs / 700) * 0.004, w: 0.285, h: 0.16 },
      score: 0.91,
      posture: 'lying',
      helmet: 'ok',
      vest: 'ok',
      goggles: 'ok',
      gloves: 'ok',
      mask: 'unknown',
      phone: false,
      phase: 0.9,
    });
  }

  // 禁区人员：站在第一个已启用的禁区形心附近（高优先级 · 禁区闯入）
  if (restrictedZone) {
    const c = polygonCentroid(restrictedZone.points);
    const bw = 0.11;
    const bh = 0.36;
    push({
      trackId: 58,
      box: {
        x: Math.min(0.9, Math.max(0.02, c.x - bw / 2)),
        y: Math.min(0.82, Math.max(0.1, c.y - bh * 0.98)),
        w: bw,
        h: bh,
      },
      score: 0.92,
      posture: 'standing',
      helmet: 'ok',
      vest: 'ok',
      goggles: 'ok',
      gloves: 'ok',
      mask: 'ok',
      phone: false,
      phase: 3.3,
    });
  }

  return actors;
}

/* ------------------------------------------------------------------ */
/* 画面绘制                                                            */
/* ------------------------------------------------------------------ */

type Ctx = CanvasRenderingContext2D;

function rr(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawCar(ctx: Ctx): void {
  // 举升机立柱
  const post = (x: number) => {
    const grad = ctx.createLinearGradient(x, 0, x + 34, 0);
    grad.addColorStop(0, '#263747');
    grad.addColorStop(0.5, '#44586a');
    grad.addColorStop(1, '#1c2a36');
    ctx.fillStyle = grad;
    rr(ctx, x, 188, 34, 286, 8);
    ctx.fill();
    ctx.fillStyle = 'rgba(245, 165, 36, 0.72)';
    for (let y = 210; y < 300; y += 22) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, 34, 8);
      ctx.clip();
      ctx.fillStyle = '#f5a524';
      ctx.fillRect(x, y, 34, 8);
      ctx.fillStyle = '#0e151c';
      ctx.beginPath();
      ctx.moveTo(x, y + 8);
      ctx.lineTo(x + 34, y);
      ctx.lineTo(x + 34, y + 8);
      ctx.lineTo(x, y + 16);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = '#0c1319';
    ctx.fillRect(x + 5, 440, 24, 34);
  };
  post(412);
  post(792);
  // 顶部横梁
  ctx.fillStyle = '#263541';
  rr(ctx, 420, 200, 400, 18, 6);
  ctx.fill();
  ctx.fillStyle = 'rgba(34, 211, 238, 0.35)';
  ctx.fillRect(432, 204, 376, 3);

  // 车辆阴影与举升臂
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.beginPath();
  ctx.ellipse(613, 408, 250, 30, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#3b4e5f';
  ctx.lineWidth = 12;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(430, 392);
  ctx.lineTo(500, 392);
  ctx.moveTo(800, 392);
  ctx.lineTo(735, 392);
  ctx.stroke();
  ctx.strokeStyle = '#f5a524';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(452, 392);
  ctx.lineTo(478, 392);
  ctx.moveTo(778, 392);
  ctx.lineTo(752, 392);
  ctx.stroke();

  // 车身
  const bodyGrad = ctx.createLinearGradient(0, 220, 0, 370);
  bodyGrad.addColorStop(0, '#8aa2b4');
  bodyGrad.addColorStop(0.45, '#5f788c');
  bodyGrad.addColorStop(1, '#3d5263');
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(452, 312);
  ctx.quadraticCurveTo(448, 268, 492, 256);
  ctx.quadraticCurveTo(530, 208, 592, 204);
  ctx.lineTo(666, 204);
  ctx.quadraticCurveTo(716, 210, 742, 258);
  ctx.quadraticCurveTo(780, 270, 782, 312);
  ctx.lineTo(782, 340);
  ctx.quadraticCurveTo(780, 360, 756, 362);
  ctx.lineTo(556, 362);
  ctx.quadraticCurveTo(530, 328, 500, 326);
  ctx.quadraticCurveTo(476, 328, 466, 362);
  ctx.lineTo(470, 362);
  ctx.quadraticCurveTo(450, 356, 452, 340);
  ctx.closePath();
  ctx.fill();

  // 车窗
  ctx.fillStyle = '#13202b';
  ctx.beginPath();
  ctx.moveTo(522, 258);
  ctx.quadraticCurveTo(542, 222, 592, 216);
  ctx.lineTo(628, 216);
  ctx.lineTo(628, 258);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(642, 258);
  ctx.lineTo(642, 216);
  ctx.lineTo(668, 216);
  ctx.quadraticCurveTo(710, 222, 730, 258);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(150, 200, 220, 0.3)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(535, 250);
  ctx.lineTo(570, 228);
  ctx.stroke();

  // 腰线、防擦条与灯光
  ctx.strokeStyle = 'rgba(230, 240, 248, 0.35)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(470, 300);
  ctx.lineTo(770, 300);
  ctx.stroke();
  ctx.fillStyle = '#f5a524';
  ctx.beginPath();
  ctx.ellipse(781, 300, 7, 12, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ff5c5c';
  rr(ctx, 451, 288, 8, 20, 3);
  ctx.fill();
  // 车门缝
  ctx.strokeStyle = 'rgba(15, 25, 33, 0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(633, 262);
  ctx.lineTo(633, 352);
  ctx.stroke();

  // 轮胎
  const wheel = (cx: number) => {
    ctx.fillStyle = '#0b1116';
    ctx.beginPath();
    ctx.arc(cx, 356, 42, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1a242d';
    ctx.beginPath();
    ctx.arc(cx, 356, 30, 0, Math.PI * 2);
    ctx.fill();
    const rim = ctx.createRadialGradient(cx, 356, 4, cx, 356, 24);
    rim.addColorStop(0, '#b4c3cf');
    rim.addColorStop(1, '#5b6c7a');
    ctx.fillStyle = rim;
    ctx.beginPath();
    ctx.arc(cx, 356, 23, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#1b2732';
    ctx.beginPath();
    ctx.arc(cx, 356, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#7d8f9d';
    ctx.lineWidth = 3;
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 10, 356 + Math.sin(a) * 10);
      ctx.lineTo(cx + Math.cos(a) * 21, 356 + Math.sin(a) * 21);
      ctx.stroke();
    }
  };
  wheel(516);
  wheel(724);
  // 车底阴影
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  rr(ctx, 478, 374, 300, 16, 8);
  ctx.fill();
}

function drawCabinet(ctx: Ctx): void {
  // 墙面标识牌
  ctx.save();
  rr(ctx, 520, 96, 250, 62, 8);
  ctx.fillStyle = '#111b23';
  ctx.fill();
  ctx.strokeStyle = 'rgba(245, 165, 36, 0.6)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#f5a524';
  ctx.font = '700 24px "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('安全作业 · 禁止入内', 645, 130);
  ctx.fillStyle = 'rgba(180, 200, 214, 0.75)';
  ctx.font = '600 12px "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('SAFETY FIRST · DEMO SCENE', 645, 148);
  ctx.restore();

  // 配电柜（位于演示禁区多边形内）
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.beginPath();
  ctx.ellipse(1106, 506, 100, 18, 0, 0, Math.PI * 2);
  ctx.fill();
  const grad = ctx.createLinearGradient(1024, 0, 1192, 0);
  grad.addColorStop(0, '#2a333c');
  grad.addColorStop(0.5, '#3d4854');
  grad.addColorStop(1, '#262f38');
  ctx.fillStyle = grad;
  rr(ctx, 1030, 300, 152, 206, 8);
  ctx.fill();
  ctx.strokeStyle = '#f5a524';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = 'rgba(245, 165, 36, 0.16)';
  ctx.fillRect(1040, 312, 132, 44);
  ctx.fillStyle = '#f5a524';
  ctx.font = '700 18px "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('配电柜', 1106, 341);
  ctx.strokeStyle = 'rgba(200, 215, 226, 0.28)';
  ctx.lineWidth = 2;
  for (let y = 378; y < 482; y += 34) {
    ctx.beginPath();
    ctx.moveTo(1044, y);
    ctx.lineTo(1168, y);
    ctx.stroke();
    ctx.fillStyle = '#6e7d8a';
    rr(ctx, 1140, y - 22, 22, 6, 3);
    ctx.fill();
  }
  // 警示三角
  ctx.fillStyle = '#f5a524';
  ctx.beginPath();
  ctx.moveTo(1086, 448);
  ctx.lineTo(1112, 490);
  ctx.lineTo(1060, 490);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#1a1204';
  ctx.font = '700 20px "Noto Sans SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
  ctx.fillText('!', 1086, 483);
  // 顶部警示灯
  ctx.fillStyle = '#f5a524';
  rr(ctx, 1088, 286, 38, 16, 6);
  ctx.fill();
  const glow = ctx.createRadialGradient(1107, 294, 2, 1107, 294, 38);
  glow.addColorStop(0, 'rgba(255, 190, 70, 0.5)');
  glow.addColorStop(1, 'rgba(255, 190, 70, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(1107, 294, 38, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 左侧工具柜
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
  ctx.beginPath();
  ctx.ellipse(118, 500, 82, 14, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#2b3945';
  rr(ctx, 54, 402, 140, 96, 8);
  ctx.fill();
  ctx.strokeStyle = '#465a6b';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#3b4c5b';
  for (let i = 0; i < 3; i += 1) {
    rr(ctx, 64, 412 + i * 28, 120, 22, 4);
    ctx.fill();
    ctx.fillStyle = '#c0ceda';
    rr(ctx, 112, 420 + i * 28, 24, 5, 3);
    ctx.fill();
    ctx.fillStyle = '#3b4c5b';
  }
  ctx.restore();

  // 右侧轮胎与警示锥
  ctx.save();
  ctx.fillStyle = '#0f161c';
  ctx.beginPath();
  ctx.arc(930, 506, 38, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#26333e';
  ctx.lineWidth = 10;
  ctx.stroke();
  ctx.fillStyle = '#131c24';
  ctx.beginPath();
  ctx.arc(948, 474, 32, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#2a3945';
  ctx.lineWidth = 8;
  ctx.stroke();
  // 锥桶
  ctx.fillStyle = '#f5a524';
  ctx.beginPath();
  ctx.moveTo(1002, 502);
  ctx.lineTo(1016, 446);
  ctx.lineTo(1032, 446);
  ctx.lineTo(1046, 502);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#e9eef2';
  ctx.beginPath();
  ctx.moveTo(1008, 482);
  ctx.lineTo(1040, 482);
  ctx.lineTo(1043, 492);
  ctx.lineTo(1005, 492);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#202b35';
  rr(ctx, 994, 500, 60, 10, 4);
  ctx.fill();
  ctx.restore();
}

function buildBackground(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = DEMO_W;
  canvas.height = DEMO_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  // 墙面
  const wall = ctx.createLinearGradient(0, 0, 0, 440);
  wall.addColorStop(0, '#101a22');
  wall.addColorStop(0.55, '#1b2832');
  wall.addColorStop(1, '#22313c');
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, DEMO_W, 440);

  // 顶棚与照明
  ctx.fillStyle = '#0a1016';
  ctx.fillRect(0, 0, DEMO_W, 58);
  const beam = (x: number, w: number) => {
    const glow = ctx.createLinearGradient(x, 20, x, 150);
    glow.addColorStop(0, 'rgba(190, 225, 245, 0.55)');
    glow.addColorStop(0.25, 'rgba(190, 225, 245, 0.14)');
    glow.addColorStop(1, 'rgba(190, 225, 245, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.moveTo(x, 44);
    ctx.lineTo(x + w, 44);
    ctx.lineTo(x + w + 90, 170);
    ctx.lineTo(x - 90, 170);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#e8f3fb';
    rr(ctx, x, 30, w, 10, 5);
    ctx.fill();
  };
  beam(170, 170);
  beam(800, 170);

  // 墙面板材接缝与设备
  ctx.strokeStyle = 'rgba(7, 12, 17, 0.5)';
  ctx.lineWidth = 3;
  for (let x = 80; x < DEMO_W; x += 160) {
    ctx.beginPath();
    ctx.moveTo(x, 58);
    ctx.lineTo(x, 418);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(120, 150, 170, 0.14)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 260);
  ctx.lineTo(DEMO_W, 260);
  ctx.stroke();
  // 管道
  ctx.strokeStyle = '#31434f';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.moveTo(0, 184);
  ctx.lineTo(360, 184);
  ctx.quadraticCurveTo(380, 184, 380, 164);
  ctx.lineTo(380, 96);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(245, 165, 36, 0.75)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, 184);
  ctx.lineTo(360, 184);
  ctx.stroke();

  // 左侧高窗与冷光
  const win = ctx.createLinearGradient(0, 96, 0, 220);
  win.addColorStop(0, 'rgba(86, 150, 190, 0.55)');
  win.addColorStop(1, 'rgba(40, 80, 105, 0.2)');
  ctx.fillStyle = win;
  rr(ctx, 46, 94, 168, 118, 6);
  ctx.fill();
  ctx.strokeStyle = 'rgba(9, 15, 20, 0.8)';
  ctx.lineWidth = 6;
  ctx.strokeRect(46, 94, 168, 118);
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(130, 94);
  ctx.lineTo(130, 212);
  ctx.moveTo(46, 152);
  ctx.lineTo(214, 152);
  ctx.stroke();

  // 墙面警示条
  const hazard = ctx.createPattern(makeStripeTile(), 'repeat');
  ctx.fillStyle = hazard ?? '#f5a524';
  ctx.fillRect(0, 398, DEMO_W, 26);
  ctx.fillStyle = 'rgba(8, 13, 18, 0.35)';
  ctx.fillRect(0, 398, DEMO_W, 3);

  // 地面
  const floor = ctx.createLinearGradient(0, 424, 0, DEMO_H);
  floor.addColorStop(0, '#1c2b36');
  floor.addColorStop(0.5, '#131e27');
  floor.addColorStop(1, '#0b1218');
  ctx.fillStyle = floor;
  ctx.fillRect(0, 424, DEMO_W, DEMO_H - 424);

  // 透视地砖
  ctx.save();
  ctx.strokeStyle = 'rgba(120, 150, 172, 0.09)';
  ctx.lineWidth = 2;
  for (let i = -7; i <= 7; i += 1) {
    ctx.beginPath();
    ctx.moveTo(640 + i * 46, 424);
    ctx.lineTo(640 + i * 165, DEMO_H);
    ctx.stroke();
  }
  for (const y of [458, 500, 552, 616, 690]) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(DEMO_W, y);
    ctx.stroke();
  }
  ctx.restore();

  // 地面安全通道线
  const lane = (x1: number, x2: number) => {
    ctx.save();
    ctx.strokeStyle = 'rgba(245, 165, 36, 0.42)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(x1, 440);
    ctx.lineTo(x2, DEMO_H);
    ctx.stroke();
    ctx.setLineDash([22, 18]);
    ctx.strokeStyle = 'rgba(10, 16, 22, 0.85)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(x1, 440);
    ctx.lineTo(x2, DEMO_H);
    ctx.stroke();
    ctx.restore();
  };
  lane(215, 95);
  lane(1075, 1195);

  // 车间设备与车辆
  drawCabinet(ctx);
  drawCar(ctx);

  // 光晕氛围
  const amb = ctx.createRadialGradient(620, 260, 80, 620, 260, 560);
  amb.addColorStop(0, 'rgba(90, 150, 185, 0.12)');
  amb.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = amb;
  ctx.fillRect(0, 0, DEMO_W, DEMO_H);

  return canvas;
}

function makeStripeTile(): HTMLCanvasElement {
  const tile = document.createElement('canvas');
  tile.width = 48;
  tile.height = 26;
  const c = tile.getContext('2d');
  if (c) {
    c.fillStyle = '#f5a524';
    c.fillRect(0, 0, 48, 26);
    c.fillStyle = '#10161c';
    c.beginPath();
    c.moveTo(0, 26);
    c.lineTo(24, 0);
    c.lineTo(40, 0);
    c.lineTo(16, 26);
    c.closePath();
    c.fill();
    c.beginPath();
    c.moveTo(24, 26);
    c.lineTo(48, 0);
    c.lineTo(64, 0);
    c.lineTo(40, 26);
    c.closePath();
    c.fill();
  }
  return tile;
}

let backgroundCache: HTMLCanvasElement | null = null;

function getBackground(): HTMLCanvasElement {
  if (!backgroundCache) backgroundCache = buildBackground();
  return backgroundCache;
}

function drawWorker(ctx: Ctx, actor: DemoActor, nowMs: number): void {
  const x = actor.box.x * DEMO_W;
  const y = actor.box.y * DEMO_H;
  const w = actor.box.w * DEMO_W;
  const h = actor.box.h * DEMO_H;
  const cx = x + w / 2;

  const P = {
    skin: '#e2b088',
    skinShade: '#c99570',
    hair: '#2a211c',
    pants: '#1d2a35',
    pantsDark: '#141d25',
    shirt: '#324452',
    shoes: '#0c1217',
    vest: '#d7e84a',
    vestShade: '#b8c93a',
    stripe: '#eef3f6',
    helmet: '#f5b53a',
    helmetDark: '#d3901c',
    phone: '#0d151d',
    mask: '#e6edf0',
    maskShade: '#c4d1d7',
    goggles: '#2b6b86',
    gogglesFrame: '#12222c',
    glove: '#d8a23c',
  };
  const handColor = actor.hasGloves ? P.glove : P.skin;

  /** 演示画面中的护目镜/口罩（真实模式由检测模型/启发式判断，仅作画面示意） */
  const drawFacePpe = (hx: number, hy: number, r: number) => {
    ctx.save();
    ctx.beginPath();
    ctx.arc(hx, hy, r, 0, Math.PI * 2);
    ctx.clip();
    if (actor.hasMask) {
      ctx.fillStyle = P.mask;
      rr(ctx, hx - r * 0.78, hy + r * 0.08, r * 1.56, r * 0.82, r * 0.32);
      ctx.fill();
      ctx.fillStyle = P.maskShade;
      ctx.fillRect(hx - r * 0.5, hy + r * 0.34, r * 1.0, Math.max(1, r * 0.08));
    }
    ctx.restore();
    if (actor.hasGoggles) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(hx, hy, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.strokeStyle = P.gogglesFrame;
      ctx.lineWidth = Math.max(2, r * 0.16);
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.ellipse(hx + side * r * 0.38, hy - r * 0.16, r * 0.34, r * 0.23, 0, 0, Math.PI * 2);
        ctx.fillStyle = P.goggles;
        ctx.fill();
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(hx - r * 0.72, hy - r * 0.16);
      ctx.lineTo(hx + r * 0.72, hy - r * 0.16);
      ctx.stroke();
      ctx.restore();
    }
  };

  // 脚下阴影
  ctx.save();
  if (actor.posture === 'lying') {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.beginPath();
    ctx.ellipse(x + w * 0.52, y + h * 0.92, w * 0.42, h * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.ellipse(cx, y + h * 0.985, w * 0.34, h * 0.045, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const cap = (px: number, py: number, r: number) => {
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  };
  const line = (x1: number, y1: number, x2: number, y2: number, width: number, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };

  const drawPhone = (px: number, py: number) => {
    ctx.save();
    ctx.fillStyle = P.phone;
    rr(ctx, px - 8, py - 13, 16, 26, 4);
    ctx.fill();
    ctx.fillStyle = '#2dd4ee';
    rr(ctx, px - 6, py - 10, 12, 18, 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(34, 211, 238, 0.35)';
    ctx.beginPath();
    ctx.arc(px, py, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  if (actor.posture === 'lying') {
    // 躺地：水平身体
    const bodyY = y + h * 0.42;
    // 腿
    line(x + w * 0.6, bodyY + h * 0.12, x + w * 0.88, bodyY - h * 0.02, w * 0.085, P.pants);
    line(x + w * 0.6, bodyY + h * 0.26, x + w * 0.86, bodyY + h * 0.28, w * 0.085, P.pants);
    ctx.fillStyle = P.shoes;
    rr(ctx, x + w * 0.87, bodyY - h * 0.13, w * 0.08, h * 0.17, 5);
    ctx.fill();
    rr(ctx, x + w * 0.85, bodyY + h * 0.16, w * 0.08, h * 0.16, 5);
    ctx.fill();
    // 躯干
    ctx.fillStyle = actor.hasVest ? P.vest : P.shirt;
    rr(ctx, x + w * 0.26, bodyY - h * 0.16, w * 0.36, h * 0.62, w * 0.07);
    ctx.fill();
    if (actor.hasVest) {
      ctx.fillStyle = P.stripe;
      ctx.fillRect(x + w * 0.33, bodyY - h * 0.12, w * 0.035, h * 0.54);
      ctx.fillRect(x + w * 0.46, bodyY - h * 0.12, w * 0.035, h * 0.54);
    }
    ctx.fillStyle = P.pantsDark;
    rr(ctx, x + w * 0.24, bodyY + h * 0.2, w * 0.36, h * 0.2, 6);
    ctx.fill();
    // 手臂
    line(x + w * 0.3, bodyY - h * 0.1, x + w * 0.16, bodyY + h * 0.2, w * 0.07, actor.hasVest ? P.vestShade : P.shirt);
    ctx.fillStyle = handColor;
    cap(x + w * 0.15, bodyY + h * 0.24, w * 0.045);
    // 头
    const hx = x + w * 0.11;
    const hy = bodyY + h * 0.02;
    ctx.fillStyle = P.skin;
    cap(hx, hy, w * 0.105);
    if (actor.hasHelmet) {
      ctx.fillStyle = P.helmet;
      ctx.beginPath();
      ctx.arc(hx, hy - h * 0.02, w * 0.115, Math.PI * 0.96, Math.PI * 2.04);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = P.helmetDark;
      ctx.fillRect(hx - w * 0.14, hy - h * 0.045, w * 0.24, h * 0.045);
    } else {
      ctx.fillStyle = P.hair;
      ctx.beginPath();
      ctx.arc(hx - w * 0.01, hy - h * 0.02, w * 0.1, Math.PI * 0.95, Math.PI * 2.02);
      ctx.closePath();
      ctx.fill();
    }
    drawFacePpe(hx, hy, w * 0.105);
    return;
  }

  const crouch = actor.posture === 'crouching';
  const shouldersY = crouch ? y + h * 0.29 : y + h * 0.21;
  const hipY = crouch ? y + h * 0.61 : y + h * 0.52;
  const headY = y + h * (crouch ? 0.12 : 0.09);
  const headR = w * 0.17;

  // 腿
  const legSwing = actor.posture === 'walking' ? Math.sin(nowMs / 300 + actor.phase) * w * 0.14 : 0;
  const legW = w * 0.17;
  if (crouch) {
    ctx.strokeStyle = P.pants;
    ctx.lineWidth = legW;
    ctx.lineCap = 'round';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(cx + side * w * 0.17, hipY);
      ctx.lineTo(cx + side * w * 0.31, y + h * 0.77);
      ctx.lineTo(cx + side * w * 0.25, y + h * 0.95);
      ctx.stroke();
    }
    ctx.fillStyle = P.shoes;
    rr(ctx, cx - w * 0.27, y + h * 0.92, w * 0.22, h * 0.07, 5);
    ctx.fill();
    rr(ctx, cx + w * 0.05, y + h * 0.92, w * 0.22, h * 0.07, 5);
    ctx.fill();
  } else {
    const leftFoot = cx - w * 0.16 + legSwing;
    const rightFoot = cx + w * 0.16 - legSwing;
    line(cx - w * 0.11, hipY, leftFoot, y + h * 0.93, legW, P.pants);
    line(cx + w * 0.11, hipY, rightFoot, y + h * 0.93, legW, P.pantsDark);
    ctx.fillStyle = P.shoes;
    rr(ctx, leftFoot - w * 0.11, y + h * 0.9, w * 0.25, h * 0.075, 5);
    ctx.fill();
    rr(ctx, rightFoot - w * 0.11, y + h * 0.9, w * 0.25, h * 0.075, 5);
    ctx.fill();
    // 裤腿反光条
    line(cx - w * 0.12, y + h * 0.76, leftFoot, y + h * 0.79, legW * 0.95, 'rgba(230, 238, 244, 0.75)');
  }

  // 躯干
  const torsoW = w * 0.64;
  const torsoH = hipY - shouldersY + h * 0.05;
  ctx.fillStyle = actor.hasVest ? P.vest : P.shirt;
  rr(ctx, cx - torsoW / 2, shouldersY - h * 0.04, torsoW, torsoH, w * 0.16);
  ctx.fill();
  if (actor.hasVest) {
    ctx.save();
    rr(ctx, cx - torsoW / 2, shouldersY - h * 0.04, torsoW, torsoH, w * 0.16);
    ctx.clip();
    ctx.fillStyle = P.stripe;
    ctx.fillRect(cx - torsoW * 0.3, shouldersY - h * 0.04, torsoW * 0.1, torsoH);
    ctx.fillRect(cx + torsoW * 0.2, shouldersY - h * 0.04, torsoW * 0.1, torsoH);
    ctx.fillRect(cx - torsoW / 2, shouldersY + torsoH * 0.4, torsoW, torsoH * 0.12);
    ctx.fillStyle = 'rgba(20, 30, 16, 0.35)';
    ctx.fillRect(cx - torsoW / 2, shouldersY + torsoH - h * 0.07, torsoW, h * 0.09);
    ctx.restore();
  } else if (actor.phone) {
    ctx.fillStyle = 'rgba(20, 30, 40, 0.4)';
    rr(ctx, cx - torsoW * 0.28, shouldersY + torsoH * 0.25, torsoW * 0.56, torsoH * 0.18, 4);
    ctx.fill();
  }

  // 手臂
  const armW = w * 0.14;
  if (actor.phone) {
    // 右手举手机到耳边
    const elbowX = cx + w * 0.32;
    const elbowY = shouldersY + h * 0.17;
    const handX = cx + w * 0.23;
    const handY = headY + h * 0.04;
    line(cx + w * 0.26, shouldersY + h * 0.02, elbowX, elbowY, armW, actor.hasVest ? P.vestShade : P.shirt);
    line(elbowX, elbowY, handX, handY, armW * 0.85, P.skin);
    ctx.fillStyle = handColor;
    cap(handX, handY, w * 0.065);
    drawPhone(handX + w * 0.02, handY - h * 0.015);
    // 左臂自然下垂
    line(cx - w * 0.26, shouldersY + h * 0.02, cx - w * 0.34, y + h * 0.52, armW, actor.hasVest ? P.vestShade : P.shirt);
    ctx.fillStyle = handColor;
    cap(cx - w * 0.34, y + h * 0.53, w * 0.058);
  } else {
    const swing = actor.posture === 'walking' ? legSwing * 1.4 : 0;
    for (const side of [-1, 1]) {
      const endX = cx + side * w * 0.31 + (side === 1 ? -swing : swing);
      const endY = y + h * 0.53;
      line(cx + side * w * 0.26, shouldersY + h * 0.02, endX, endY, armW, actor.hasVest ? P.vestShade : P.shirt);
      ctx.fillStyle = handColor;
      cap(endX, endY + h * 0.02, w * 0.058);
    }
  }

  // 头部与安全帽
  ctx.fillStyle = P.skin;
  cap(cx, headY, headR);
  ctx.fillStyle = P.skinShade;
  ctx.beginPath();
  ctx.arc(cx, headY + headR * 0.2, headR * 0.85, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.fill();
  if (actor.hasHelmet) {
    ctx.fillStyle = P.helmet;
    ctx.beginPath();
    ctx.arc(cx, headY - headR * 0.12, headR * 1.08, Math.PI * 0.98, Math.PI * 2.02);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = P.helmetDark;
    rr(ctx, cx - headR * 1.28, headY - headR * 0.42, headR * 2.5, headR * 0.34, headR * 0.16);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    rr(ctx, cx - headR * 0.5, headY - headR * 0.85, headR * 0.5, headR * 0.16, headR * 0.08);
    ctx.fill();
  } else {
    ctx.fillStyle = P.hair;
    ctx.beginPath();
    ctx.arc(cx, headY - headR * 0.12, headR * 1.02, Math.PI * 0.95, Math.PI * 2.04);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = P.hair;
    ctx.beginPath();
    ctx.ellipse(cx - headR * 0.78, headY, headR * 0.24, headR * 0.42, 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(cx + headR * 0.78, headY, headR * 0.24, headR * 0.42, -0.2, 0, Math.PI * 2);
    ctx.fill();
  }
  drawFacePpe(cx, headY, headR);
}

/** 把合成车间画面绘制到目标 canvas context 上（会按目标尺寸缩放） */
export function renderDemoScene(
  ctx: Ctx,
  width: number,
  height: number,
  nowMs: number,
  zones: Zone[],
): void {
  const bg = getBackground();
  ctx.save();
  // 背景为不透明整帧画面，直接覆盖上一帧，避免先 clearRect 造成截图/合成时出现空白闪帧
  ctx.scale(width / DEMO_W, height / DEMO_H);
  ctx.drawImage(bg, 0, 0);
  const actors = getDemoActors(nowMs, zones ?? []);
  for (const actor of actors) drawWorker(ctx, actor, nowMs);
  ctx.restore();
}

/** 生成一帧演示画面的 JPEG dataURL（供 mock RTSP 帧、演示告警快照使用） */
export function renderDemoFrameDataUrl(
  zones: Zone[],
  nowMs = Date.now(),
  width = 960,
  height = 540,
): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    renderDemoScene(ctx, width, height, nowMs, zones);
    return canvas.toDataURL('image/jpeg', 0.82);
  } catch {
    return null;
  }
}
