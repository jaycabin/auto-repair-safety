import { describe, expect, it } from 'vitest';
import { RULE_META } from '../../../shared/defaults';
import type { EventRecord, NormalizedBox, PersonAnalysis } from '../../../shared/types';
import {
  SCENE_HINT_WINDOW_MS,
  deriveLiveHints,
  deriveSceneHints,
  eventMetaFacts,
  eventTrackTag,
  isSceneRule,
  mergeSceneBoxes,
  normalizeBox,
  normalizeSceneBoxes,
  personFlags,
  personStatus,
  personTone,
} from '../overlayModel';

const NOW = 1_800_000_000_000;
const BOX: NormalizedBox = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

function person(partial: Partial<PersonAnalysis> = {}): PersonAnalysis {
  return {
    trackId: 12,
    box: BOX,
    score: 0.9,
    posture: 'standing',
    helmet: 'ok',
    vest: 'ok',
    goggles: 'ok',
    gloves: 'ok',
    mask: 'ok',
    phone: false,
    restricted: false,
    underCar: false,
    inZones: [],
    ...partial,
  };
}

function event(
  type: EventRecord['type'],
  partial: Partial<EventRecord> = {},
): EventRecord {
  return {
    id: `evt-${type}`,
    type,
    severity: RULE_META[type].severity,
    cameraId: 'cam-1',
    cameraName: '1 号工位',
    startedAt: NOW - 2000,
    triggeredAt: NOW - 1000,
    title: RULE_META[type].label,
    message: RULE_META[type].speech,
    reviewStatus: 'open',
    ...partial,
  };
}

describe('人员标签与配色（与 LiveOverlay / Canvas 共用口径）', () => {
  it('护目镜/手套/口罩缺失会追加标签并降级为 warn', () => {
    const p = person({ goggles: 'missing', gloves: 'missing', mask: 'missing' });
    expect(personFlags(p)).toEqual(['未戴护目镜', '未戴手套', '未戴口罩']);
    expect(personTone(p)).toBe('warn');
    expect(personStatus(p)).toBe('未戴护目镜 · 未戴手套 · 未戴口罩');
  });

  it('扩展字段 unknown 不导致"无法判定"，也不显示缺失', () => {
    const p = person({ goggles: 'unknown', gloves: 'unknown', mask: 'unknown' });
    expect(personFlags(p)).toEqual([]);
    expect(personTone(p)).toBe('ok');
    expect(personStatus(p)).toBeNull();
  });

  it('基础字段无法判定时仍显示"无法判定"', () => {
    const p = person({ helmet: 'unknown', goggles: 'unknown', gloves: 'unknown', mask: 'unknown' });
    expect(personStatus(p)).toBe('无法判定');
    expect(personTone(p)).toBe('unknown');
  });

  it('危险状态优先于 PPE 缺失；车辆接近作为额外标签提升为 danger', () => {
    const lying = person({ posture: 'lying', mask: 'missing' });
    expect(personTone(lying)).toBe('danger');
    expect(personFlags(lying)).toEqual(['疑似跌倒', '未戴口罩']);
    expect(personStatus(lying)).toBe('疑似跌倒 · 未戴口罩');

    const normal = person();
    expect(personTone(normal, ['车辆接近'])).toBe('danger');
    expect(personFlags(normal, ['车辆接近'])).toEqual(['车辆接近']);
    // 同一额外标签只出现一次，且不覆盖已有标签
    expect(personFlags(person({ phone: true }), ['车辆接近', '车辆接近'])).toEqual([
      '使用手机',
      '车辆接近',
    ]);
  });

  it('标签只显示前 3 条，避免遮挡画面', () => {
    const p = person({
      restricted: true,
      helmet: 'missing',
      vest: 'missing',
      goggles: 'missing',
      gloves: 'missing',
      mask: 'missing',
    });
    expect(personStatus(p)).toBe('进入禁区 · 未戴安全帽 · 未穿反光背心');
  });
});

describe('scene 级事件展示辅助', () => {
  it('occupancy/fire/smoke 不显示人员编号，即使历史数据误带 trackId', () => {
    expect(isSceneRule('occupancy')).toBe(true);
    expect(isSceneRule('fire')).toBe(true);
    expect(isSceneRule('smoke')).toBe(true);
    expect(isSceneRule('vehicle')).toBe(false);
    expect(eventTrackTag({ type: 'occupancy' })).toBeNull();
    expect(eventTrackTag({ type: 'fire', trackId: 7 })).toBeNull();
    expect(eventTrackTag({ type: 'vehicle', trackId: 27 })).toBe('人员 #27');
    expect(eventTrackTag({ type: 'helmet', trackId: 12 })).toBe('人员 #12');
    expect(eventTrackTag({ type: 'helmet' })).toBeNull();
  });

  it('扩展规则证据字段转为可展示事实；旧规则返回空数组', () => {
    expect(
      eventMetaFacts(
        event('vehicle', {
          trackId: 27,
          meta: {
            vehicleType: 'truck',
            gap: 0.045,
            proximity: 0.06,
            speed: 0.1234,
            vehicleTrackId: 3,
          },
        }),
      ),
    ).toEqual([
      { label: '车辆类型', value: '货车' },
      { label: '近似框间距', value: '0.045' },
      { label: '接近阈值', value: '0.060' },
      { label: '车辆估速', value: '0.12' },
      { label: '车辆轨迹', value: '#3' },
    ]);

    expect(
      eventMetaFacts(
        event('occupancy', {
          meta: { count: 5, limit: 4, trackIds: [12, 27, 35, 58, 63] },
        }),
      ),
    ).toEqual([
      { label: '当前人数', value: '5 人' },
      { label: '人数上限', value: '4 人' },
      { label: '画面人员', value: '#12 #27 #35 #58 #63' },
    ]);

    expect(
      eventMetaFacts(event('fire', { meta: { confidence: 0.72, threshold: 0.55 } })),
    ).toEqual([
      { label: '候选分数', value: '0.72' },
      { label: '判定阈值', value: '0.55' },
    ]);

    expect(
      eventMetaFacts(
        event('goggles', {
          trackId: 12,
          meta: { heuristicScore: 0.88, heuristicThreshold: 0.55, heuristicSource: 'negative' },
        }),
      ),
    ).toEqual([
      { label: '证据分数', value: '0.88' },
      { label: '判定阈值', value: '0.55' },
      { label: '判定来源', value: '负向证据（未见覆盖）' },
    ]);

    expect(eventMetaFacts(event('helmet', { trackId: 12, meta: { confidence: 0.9 } }))).toEqual([]);
  });
});

describe('正常化与场景框合并', () => {
  it('normalizeBox 夹取越界值、拒绝非正宽高', () => {
    expect(normalizeBox({ x: -0.2, y: 0.9, w: 0.4, h: 0.3 })).toEqual({
      x: 0,
      y: 0.9,
      w: 0.4,
      h: 0.1,
    });
    expect(normalizeBox({ x: 0.2, y: 0.2, w: 0, h: 0.2 })).toBeUndefined();
    expect(normalizeBox({ x: 'a', y: 0, w: 1, h: 1 })).toBeUndefined();
    expect(normalizeBox(null)).toBeUndefined();
  });

  it('主进程 sceneBoxes 原样保留，非法项静默丢弃', () => {
    const boxes = normalizeSceneBoxes([
      { kind: 'vehicle', label: 'car', score: 0.86, box: BOX },
      { kind: 'fire', label: 'fire', score: 2, box: { x: 0.6, y: 0.5, w: 0.1, h: 0.1 } },
      { kind: 'bogus', label: 'x', score: 0.5, box: BOX },
      { kind: 'smoke', label: 'smoke', score: 0.5, box: { x: 0, y: 0, w: 0, h: 0 } },
    ]);
    expect(boxes).toEqual([
      { kind: 'vehicle', label: 'car', score: 0.86, box: BOX },
      { kind: 'fire', label: 'fire', score: 1, box: { x: 0.6, y: 0.5, w: 0.1, h: 0.1 } },
    ]);
    expect(normalizeSceneBoxes(undefined)).toEqual([]);
    expect(normalizeSceneBoxes('bad')).toEqual([]);
  });

  it('逐帧检测框优先；同一类别有逐帧框时事件框兜底不重复；不同类别仍补充', () => {
    const hints = deriveSceneHints(
      [
        event('vehicle', {
          id: 'h-vehicle',
          triggeredAt: NOW - 500,
          meta: { vehicleBox: { x: 0.3, y: 0.2, w: 0.2, h: 0.2 }, vehicleType: 'car' },
        }),
        event('fire', {
          id: 'h-fire',
          triggeredAt: NOW - 500,
          meta: { box: { x: 0.6, y: 0.5, w: 0.1, h: 0.1 }, confidence: 0.7 },
        }),
        event('smoke', {
          id: 'h-smoke',
          triggeredAt: NOW - 500,
          meta: { box: { x: 0.7, y: 0.4, w: 0.12, h: 0.16 }, confidence: 0.6 },
        }),
      ],
      NOW,
    );
    const merged = mergeSceneBoxes(
      [
        { kind: 'vehicle', label: 'car', score: 0.9, box: { x: 0.31, y: 0.21, w: 0.2, h: 0.2 } },
        { kind: 'fire', label: 'fire', score: 0.72, box: { x: 0.61, y: 0.51, w: 0.1, h: 0.1 } },
      ],
      hints,
    );
    expect(merged.map((item) => item.type)).toEqual(['vehicle', 'fire', 'smoke']);
    expect(merged[0]).toMatchObject({
      title: '车辆',
      text: '轿车',
      color: '#f0cc7e',
      box: { x: 0.31, y: 0.21, w: 0.2, h: 0.2 },
    });
    // 逐帧火焰框优先于事件框
    expect(merged[1]).toMatchObject({ title: '火焰', text: '0.72', box: { x: 0.61, y: 0.51 } });
    // 烟雾没有逐帧框，使用事件兜底
    expect(merged[2]).toMatchObject({
      title: '烟雾',
      text: '候选分数 0.60',
      box: { x: 0.7, y: 0.4, w: 0.12, h: 0.16 },
    });
    // 没有场景框/hints 时返回空
    expect(mergeSceneBoxes(undefined, undefined)).toEqual([]);
  });
});

describe('最近窗口内的场景提示', () => {
  const events: EventRecord[] = [
    event('occupancy', {
      id: 'occ-1',
      triggeredAt: NOW - 1000,
      meta: { count: 5, limit: 4, trackIds: [12, 27, 35, 58, 63] },
    }),
    event('vehicle', {
      id: 'vehicle-1',
      triggeredAt: NOW - 2000,
      trackId: 27,
      meta: {
        vehicleType: 'car',
        gap: 0.045,
        speed: 0.12,
        proximity: 0.06,
        vehicleTrackId: 3,
        vehicleBox: { x: 0.34, y: 0.25, w: 0.3, h: 0.32 },
      },
    }),
    event('fire', {
      id: 'fire-1',
      triggeredAt: NOW - 3000,
      meta: { box: { x: 0.6, y: 0.5, w: 0.1, h: 0.1 }, confidence: 0.72 },
    }),
    event('smoke', {
      id: 'smoke-old',
      triggeredAt: NOW - SCENE_HINT_WINDOW_MS - 1,
      meta: { box: { x: 0.7, y: 0.4, w: 0.1, h: 0.1 }, confidence: 0.6 },
    }),
    event('goggles', { id: 'goggles-1', triggeredAt: NOW - 1000, trackId: 12 }),
  ];

  it('按固定顺序返回 occupancy / vehicle / fire / smoke，并派生车辆人员标签', () => {
    const hints = deriveLiveHints(events, NOW);
    expect(hints.sceneHints.map((hint) => hint.type)).toEqual([
      'occupancy',
      'vehicle',
      'fire',
    ]);
    expect(hints.sceneHints[0]).toMatchObject({
      id: 'occ-1',
      label: '人数超限',
      text: '当前 5 人 · 上限 4 人',
    });
    expect(hints.sceneHints[0].box).toBeUndefined();
    expect(hints.sceneHints[1]).toMatchObject({
      label: '车辆接近',
      text: '轿车 · 间距 0.045 · 车速 0.12',
      trackId: 27,
      box: { x: 0.34, y: 0.25, w: 0.3, h: 0.32 },
    });
    expect(hints.sceneHints[2]).toMatchObject({
      label: '火焰',
      text: '候选分数 0.72',
      box: { x: 0.6, y: 0.5, w: 0.1, h: 0.1 },
    });
    expect(hints.personExtraFlags).toEqual({ 27: ['车辆接近'] });
    expect(deriveSceneHints(events, NOW).map((hint) => hint.type)).toEqual([
      'occupancy',
      'vehicle',
      'fire',
    ]);
  });

  it('窗口过期、未来事件、空输入均不产生提示', () => {
    expect(deriveLiveHints(events, NOW + SCENE_HINT_WINDOW_MS + 1).sceneHints).toEqual([]);
    const future = deriveLiveHints(
      [event('fire', { id: 'future-fire', triggeredAt: NOW + 2000 })],
      NOW,
    );
    expect(future.sceneHints).toEqual([]);
    // 允许 500ms 内的轻微时钟偏差
    const slightlyFuture = deriveLiveHints(
      [event('fire', { id: 'skew-fire', triggeredAt: NOW + 300 })],
      NOW,
    );
    expect(slightlyFuture.sceneHints.map((hint) => hint.id)).toEqual(['skew-fire']);
    expect(deriveLiveHints([], NOW)).toEqual({ sceneHints: [], personExtraFlags: {} });
    expect(deriveLiveHints(undefined as unknown as EventRecord[], NOW)).toEqual({
      sceneHints: [],
      personExtraFlags: {},
    });
  });

  it('同一规则只保留窗口内最新一条；未知/损坏的 meta 不崩溃', () => {
    const newerFire = event('fire', {
      id: 'fire-2',
      triggeredAt: NOW - 200,
      meta: { box: { x: 0.4, y: 0.4, w: 0.1, h: 0.1 }, confidence: 0.8 },
    });
    const hints = deriveLiveHints([...events, newerFire], NOW).sceneHints;
    const fire = hints.find((hint) => hint.type === 'fire');
    expect(fire?.id).toBe('fire-2');
    expect(fire?.text).toBe('候选分数 0.80');

    const malformed = event('vehicle', {
      id: 'bad-vehicle',
      triggeredAt: NOW - 100,
      meta: { vehicleBox: { x: 0.1, y: 0.1, w: 0, h: 0.2 } },
    });
    const badHints = deriveLiveHints([malformed], NOW);
    expect(badHints.sceneHints[0]).toMatchObject({ id: 'bad-vehicle', label: '车辆接近' });
    expect(badHints.sceneHints[0].box).toBeUndefined();
  });
});
