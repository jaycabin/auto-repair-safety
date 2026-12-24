import { describe, expect, it } from 'vitest';
import type { Keypoint, PersonAnalysis, Zone } from '../../../shared/types';
import {
  annotationScale,
  boxToPixels,
  buildAnnotationModel,
  type AnnotationFrameData,
} from '../annotationRenderer';

const KEYPOINTS: Keypoint[] = Array.from({ length: 17 }, (_, index) => ({
  x: 0.2 + (index % 5) * 0.05,
  y: 0.3 + Math.floor(index / 5) * 0.08,
  score: 0.9,
}));

function person(partial: Partial<PersonAnalysis> = {}): PersonAnalysis {
  return {
    trackId: 27,
    box: { x: 0.25, y: 0.4, w: 0.1, h: 0.3 },
    score: 0.92,
    posture: 'standing',
    helmet: 'ok',
    vest: 'ok',
    goggles: 'missing',
    gloves: 'missing',
    mask: 'ok',
    phone: false,
    restricted: false,
    underCar: false,
    inZones: [],
    keypoints: KEYPOINTS,
    ...partial,
  };
}

const ZONES: Zone[] = [
  {
    id: 'zone-1',
    name: '配电柜禁区',
    kind: 'restricted',
    enabled: true,
    points: [
      { x: 0.5, y: 0.5 },
      { x: 0.9, y: 0.5 },
      { x: 0.9, y: 0.9 },
      { x: 0.5, y: 0.9 },
    ],
  },
  {
    id: 'zone-2',
    name: '停用区域',
    kind: 'undercar',
    enabled: false,
    points: [
      { x: 0.1, y: 0.1 },
      { x: 0.2, y: 0.1 },
      { x: 0.2, y: 0.2 },
    ],
  },
];

function frame(partial: Partial<AnnotationFrameData> = {}): AnnotationFrameData {
  return {
    width: 1280,
    height: 720,
    persons: [person()],
    zones: ZONES,
    showSkeleton: true,
    hud: {
      cameraName: '1 号工位',
      sourceLabel: '本地视频',
      timestamp: new Date(2026, 11, 23, 21, 5, 9).getTime(),
    },
    ...partial,
  };
}

describe('标注 Canvas 模型（纯函数，坐标与标签口径）', () => {
  it('归一化人员框按画面宽高换算为像素，并保留扩展 PPE 标签', () => {
    const model = buildAnnotationModel(frame());
    expect(model.width).toBe(1280);
    expect(model.height).toBe(720);
    expect(model.scale).toBe(1);
    expect(model.persons).toHaveLength(1);
    const p = model.persons[0];
    expect(p.box).toEqual({ x: 320, y: 288, w: 128, h: 216 });
    expect(p.tone).toBe('warn');
    expect(p.color).toBe('#f0cc7e');
    expect(p.label).toBe('#27 未戴护目镜 · 未戴手套');
    expect(p.flags).toEqual(['未戴护目镜', '未戴手套']);
    expect(p.labelAbove).toBe(true);
    expect(p.skeletonEdges.length).toBeGreaterThan(0);
    expect(p.skeletonJoints).toHaveLength(17);
  });

  it('关闭骨架开关时不输出骨架；缺少关键点时不崩溃', () => {
    const noSkeleton = buildAnnotationModel(frame({ showSkeleton: false }));
    expect(noSkeleton.persons[0].skeletonEdges).toEqual([]);
    expect(noSkeleton.persons[0].skeletonJoints).toEqual([]);

    const noPoints = buildAnnotationModel(
      frame({ persons: [person({ keypoints: undefined, box: { x: 0.2, y: 0.01, w: 0.1, h: 0.2 } })] }),
    );
    expect(noPoints.persons[0].skeletonEdges).toEqual([]);
    expect(noPoints.persons[0].labelAbove).toBe(false);
  });

  it('车辆接近等额外标签参与配色与标签，与 LiveOverlay 一致', () => {
    const model = buildAnnotationModel(
      frame({
        personExtraFlags: { 27: ['车辆接近'] },
      }),
    );
    expect(model.persons[0].tone).toBe('danger');
    expect(model.persons[0].flags).toEqual(['未戴护目镜', '未戴手套', '车辆接近']);
    expect(model.persons[0].label).toBe('#27 未戴护目镜 · 未戴手套 · 车辆接近');
  });

  it('区域多边形保留归一化顶点，标签位于形心像素位置', () => {
    const model = buildAnnotationModel(frame());
    expect(model.zones).toHaveLength(2);
    const zone = model.zones[0];
    expect(zone.name).toBe('配电柜禁区');
    expect(zone.color).toBe('#ff9e88');
    expect(zone.fill).toBe('rgba(255, 158, 136, 0.12)');
    expect(zone.label).toEqual({ x: 896, y: 504 });
    expect(model.zones[1].enabled).toBe(false);
  });

  it('逐帧场景框优先于事件框，并按像素绘制；无框的场景提示进入顶部 chips', () => {
    const data = frame({
      sceneBoxes: [
        { kind: 'vehicle', label: 'car', score: 0.86, box: { x: 0.34, y: 0.25, w: 0.3, h: 0.32 } },
        { kind: 'fire', label: 'fire', score: 0.72, box: { x: 0.61, y: 0.5, w: 0.1, h: 0.1 } },
      ],
      sceneHints: [
        {
          id: 'h-occ',
          type: 'occupancy',
          label: '人数超限',
          title: '作业人数超限',
          severity: 'high',
          text: '当前 5 人 · 上限 4 人',
          triggeredAt: 1,
        },
        {
          id: 'h-vehicle',
          type: 'vehicle',
          label: '车辆接近',
          title: '车辆接近人员',
          severity: 'high',
          text: '轿车 · 间距 0.045',
          box: { x: 0.3, y: 0.2, w: 0.2, h: 0.2 },
          triggeredAt: 2,
        },
        {
          id: 'h-fire',
          type: 'fire',
          label: '火焰',
          title: '检测到火焰',
          severity: 'high',
          text: '候选分数 0.8',
          box: { x: 0.4, y: 0.4, w: 0.1, h: 0.1 },
          triggeredAt: 3,
        },
        {
          id: 'h-smoke',
          type: 'smoke',
          label: '烟雾',
          title: '检测到烟雾',
          severity: 'high',
          text: '候选分数 0.6',
          box: { x: 0.7, y: 0.4, w: 0.12, h: 0.16 },
          triggeredAt: 4,
        },
      ],
    });
    const model = buildAnnotationModel(data);
    // 车辆/火焰使用逐帧框；车辆事件框不重复；烟雾无逐帧框 → 事件兜底
    expect(model.scenes.map((scene) => scene.type)).toEqual(['vehicle', 'fire', 'smoke']);
    expect(model.scenes[0].box).toEqual({
      x: 0.34 * 1280,
      y: 0.25 * 720,
      w: 0.3 * 1280,
      h: 0.32 * 720,
    });
    expect(model.scenes[0]).toMatchObject({ label: '车辆', text: '轿车', color: '#f0cc7e' });
    expect(model.scenes[1]).toMatchObject({ label: '火焰', text: '0.72', color: '#ff9e88' });
    expect(model.scenes[2]).toMatchObject({
      label: '烟雾',
      text: '候选分数 0.6',
      color: '#d7ddd7',
      box: { x: 0.7 * 1280, y: 0.4 * 720, w: 0.12 * 1280, h: 0.16 * 720 },
    });
    // 顶部场景 chips 来自事件提示（含无框的 occupancy）
    expect(model.sceneChips).toEqual([
      '人数超限 · 当前 5 人 · 上限 4 人',
      '车辆接近 · 轿车 · 间距 0.045',
      '火焰 · 候选分数 0.8',
      '烟雾 · 候选分数 0.6',
    ]);
  });

  it('没有检测数据时仍返回可绘制的空模型与带时间的水印', () => {
    const model = buildAnnotationModel(
      frame({
        persons: [],
        zones: [],
        sceneBoxes: undefined,
        sceneHints: undefined,
      }),
    );
    expect(model.persons).toEqual([]);
    expect(model.zones).toEqual([]);
    expect(model.scenes).toEqual([]);
    expect(model.sceneChips).toEqual([]);
    expect(model.hud?.text).toBe('安修卫士 · 1 号工位 · 本地视频');
    expect(model.hud?.sub).toBe('2026-12-23 21:05:09');
  });

  it('非 720p 画面按高度缩放标签基准；非法尺寸回退到 1280×720', () => {
    expect(annotationScale(720)).toBe(1);
    expect(annotationScale(1080)).toBe(1.5);
    expect(annotationScale(0)).toBe(1);
    expect(annotationScale(Number.NaN)).toBe(1);

    const model = buildAnnotationModel(
      frame({ width: 0, height: Number.NaN, zones: [], persons: [], hud: undefined }),
    );
    expect(model.width).toBe(1280);
    expect(model.height).toBe(720);
    expect(model.hud).toBeNull();
  });

  it('boxToPixels 对越界框夹取到画面内', () => {
    expect(boxToPixels({ x: 0.9, y: 0.8, w: 0.5, h: 0.5 }, 1000, 500)).toEqual({
      x: 900,
      y: 400,
      w: 100,
      h: 100,
    });
    expect(boxToPixels({ x: -0.1, y: -0.2, w: 0.4, h: 0.5 }, 1000, 500)).toEqual({
      x: 0,
      y: 0,
      w: 400,
      h: 250,
    });
  });
});
