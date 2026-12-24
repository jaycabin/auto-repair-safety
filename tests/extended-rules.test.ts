/**
 * v1.2 扩展规则分析器测试：
 * - 人员级启发式：goggles/gloves/mask 的正/负向证据、兜底缺失条件、灵敏度与档位门控；
 * - 车辆接近：IoU/中心匹配跟踪、行驶 vs 静止、近似框间距阈值、事件保留人员 trackId；
 * - 人数超限：最小尺寸过滤、limit 边界、confirm/cooldown、全局计时与 reset；
 * - 火焰/烟雾：场景级证据门限、confirm/cooldown、schedule、事件省略 trackId；
 * - 默认关闭：默认配置下不产生扩展事件。
 */
import { describe, expect, it } from 'vitest';
import {
  EXTENDED_THRESHOLDS,
  SafetyAnalyzer,
  type AnalyzeOutput,
  type AnalyzerConfig,
} from '../src/main/analyzer';
import { RULE_KEYS, RULE_META, cloneRules } from '../src/shared/defaults';
import type {
  EventRecord,
  Keypoint,
  ModelProfile,
  NormalizedBox,
  RawDetection,
  RawPose,
  RuleKey,
  RuleSettings,
  Sensitivity,
  TimeWindow,
  VisionFrameResult,
} from '../src/shared/types';

const CAMERA = { cameraId: 'cam-ext', cameraName: '扩展规则测试工位' };
const PERSON_BOX: NormalizedBox = { x: 0.35, y: 0.1, w: 0.24, h: 0.8 };

function box(x: number, y: number, w: number, h: number): NormalizedBox {
  return { x, y, w, h };
}

function det(
  label: string,
  b: NormalizedBox,
  score = 0.9,
  model: RawDetection['model'] = 'coco',
): RawDetection {
  return { model, label, score, box: b };
}

function heuristicDet(label: string, score: number, b: NormalizedBox): RawDetection {
  return { model: 'heuristic', label, score, box: b };
}

function frame(detections: RawDetection[], poses: RawPose[] = []): VisionFrameResult {
  return {
    width: 1280,
    height: 720,
    detections,
    poses,
    timings: { preprocessMs: 0, detectMs: 0, poseMs: 0, totalMs: 0 },
  };
}

/** 站立姿态：头/眼/耳/鼻/腕均可见（阈值 0.9），可用参数降低头部或腕部可见性。 */
function makePose(
  poseBox: NormalizedBox = PERSON_BOX,
  options: { headScore?: number; wristScore?: number } = {},
): RawPose {
  const kps: Keypoint[] = Array.from({ length: 17 }, () => ({
    x: poseBox.x + poseBox.w / 2,
    y: poseBox.y + poseBox.h / 2,
    score: 0,
  }));
  const set = (index: number, rx: number, ry: number, score = 0.9): void => {
    kps[index] = { x: poseBox.x + rx * poseBox.w, y: poseBox.y + ry * poseBox.h, score };
  };
  const head = options.headScore ?? 0.9;
  const wrist = options.wristScore ?? 0.9;
  set(0, 0.5, 0.1, head);
  set(1, 0.47, 0.08, head);
  set(2, 0.53, 0.08, head);
  set(3, 0.44, 0.09, head);
  set(4, 0.56, 0.09, head);
  set(5, 0.4, 0.25);
  set(6, 0.6, 0.25);
  set(7, 0.35, 0.4);
  set(8, 0.65, 0.4);
  set(9, 0.36, 0.52, wrist);
  set(10, 0.64, 0.52, wrist);
  set(11, 0.42, 0.55);
  set(12, 0.58, 0.55);
  set(13, 0.44, 0.75);
  set(14, 0.56, 0.75);
  set(15, 0.45, 0.95);
  set(16, 0.55, 0.95);
  return { score: 0.9, box: poseBox, keypoints: kps };
}

interface ConfigOptions {
  keys: RuleKey[];
  overrides?: Partial<Record<RuleKey, Partial<RuleSettings>>>;
  sensitivity?: Sensitivity;
  modelProfile?: ModelProfile;
}

/** 仅启用 keys 中规则的配置（扩展规则默认关闭，必须显式开启）。 */
function configFor(options: ConfigOptions): AnalyzerConfig {
  const rules = cloneRules();
  for (const key of RULE_KEYS) rules[key] = { ...rules[key], enabled: false };
  for (const key of options.keys) rules[key] = { ...rules[key], enabled: true };
  for (const key of options.keys) {
    const override = options.overrides?.[key];
    if (override) rules[key] = { ...rules[key], ...override };
  }
  return {
    ...CAMERA,
    zones: [],
    rules,
    sensitivity: options.sensitivity ?? 'standard',
    ...(options.modelProfile ? { modelProfile: options.modelProfile } : {}),
  };
}

function allEvents(outputs: AnalyzeOutput[]): EventRecord[] {
  return outputs.flatMap((out) => out.events);
}

/** 证据框：位于 PERSON_BOX 上半部/手部，供启发式证据归属使用。 */
const EV_GOGGLES = box(0.42, 0.13, 0.1, 0.04);
const EV_MASK = box(0.42, 0.18, 0.1, 0.04);
const EV_GLOVE = box(0.37, 0.48, 0.1, 0.08);

function ppeFrame(evidence: RawDetection[], pose = makePose()): VisionFrameResult {
  return frame([det('person', PERSON_BOX), ...evidence], [pose]);
}

/* ------------------------------------------------------------------ */
/* 人员级：护目镜 / 手套 / 口罩                                        */
/* ------------------------------------------------------------------ */

describe('goggles/gloves/mask 启发式状态与事件', () => {
  it('无证据但面部/手部可见且人物足够大 → 缺失兜底并触发；新字段齐全', () => {
    const config = configFor({
      keys: ['goggles', 'gloves', 'mask'],
      overrides: {
        goggles: { confirmSec: 1, cooldownSec: 5 },
        gloves: { confirmSec: 1, cooldownSec: 5 },
        mask: { confirmSec: 1, cooldownSec: 5 },
      },
    });
    const analyzer = new SafetyAnalyzer();
    const raw = ppeFrame([]);
    const first = analyzer.analyze({ raw, now: 0, config });
    expect(first.events).toHaveLength(0);
    expect(first.persons[0].goggles).toBe('missing');
    expect(first.persons[0].gloves).toBe('missing');
    expect(first.persons[0].mask).toBe('missing');

    const mid = analyzer.analyze({ raw, now: 999, config });
    expect(mid.events).toHaveLength(0);
    const out = analyzer.analyze({ raw, now: 1000, config });
    expect(out.events.map((event) => event.type)).toEqual(['goggles', 'gloves', 'mask']);
    for (const event of out.events) {
      expect(event.trackId).toBe(1);
      expect(event.cameraName).toBe('扩展规则测试工位');
      expect(event.reviewStatus).toBe('open');
      expect(event.startedAt).toBe(0);
      expect(event.triggeredAt).toBe(1000);
      expect(event.severity).toBe('medium');
      expect(event.meta?.heuristicSource).toBe('fallback');
      expect(event.meta?.heuristicThreshold).toBe(0.55);
      expect(event.detail).toContain('兜底判缺失');
      expect(event.message).toBe(RULE_META[event.type].speech);
      expect(event.title).toBe(RULE_META[event.type].label);
    }
  });

  it('正向证据 → ok 不触发；负向证据 → missing 并在 confirmSec 后触发', () => {
    const config = configFor({
      keys: ['goggles', 'gloves', 'mask'],
      overrides: {
        goggles: { confirmSec: 0.5, cooldownSec: 5 },
        gloves: { confirmSec: 0.5, cooldownSec: 5 },
        mask: { confirmSec: 0.5, cooldownSec: 5 },
      },
    });
    const positive = ppeFrame([
      heuristicDet('goggles', 0.8, EV_GOGGLES),
      heuristicDet('glove', 0.8, EV_GLOVE),
      heuristicDet('mask', 0.8, EV_MASK),
    ]);
    const positiveAnalyzer = new SafetyAnalyzer();
    for (const now of [0, 500, 1000, 2000]) {
      const out = positiveAnalyzer.analyze({ raw: positive, now, config });
      expect(out.persons[0].goggles).toBe('ok');
      expect(out.persons[0].gloves).toBe('ok');
      expect(out.persons[0].mask).toBe('ok');
      expect(out.events).toHaveLength(0);
    }

    const negative = ppeFrame([
      heuristicDet('nogoggles', 0.8, EV_GOGGLES),
      heuristicDet('noglove', 0.8, EV_GLOVE),
      heuristicDet('nomask', 0.8, EV_MASK),
    ]);
    const negativeAnalyzer = new SafetyAnalyzer();
    const first = negativeAnalyzer.analyze({ raw: negative, now: 0, config });
    expect(first.persons[0].goggles).toBe('missing');
    expect(first.persons[0].gloves).toBe('missing');
    expect(first.persons[0].mask).toBe('missing');
    expect(first.events).toHaveLength(0);
    const mid = negativeAnalyzer.analyze({ raw: negative, now: 499, config });
    expect(mid.events).toHaveLength(0);
    const out = negativeAnalyzer.analyze({ raw: negative, now: 500, config });
    expect(out.events.map((event) => event.type)).toEqual(['goggles', 'gloves', 'mask']);
    for (const event of out.events) {
      expect(event.meta?.heuristicSource).toBe('negative');
      expect(event.meta?.heuristicScore).toBe(0.8);
      expect(event.detail).toContain('启发式分数 0.80');
    }
  });

  it('正负证据并存：负向分数不低 0.05 以上判 missing，否则 ok', () => {
    const config = configFor({ keys: ['goggles'] });
    const negativeWins = ppeFrame([
      heuristicDet('goggles', 0.8, EV_GOGGLES),
      heuristicDet('nogoggles', 0.84, EV_GOGGLES),
    ]);
    const a = new SafetyAnalyzer();
    expect(a.analyze({ raw: negativeWins, now: 0, config }).persons[0].goggles).toBe('missing');

    const positiveWins = ppeFrame([
      heuristicDet('goggles', 0.9, EV_GOGGLES),
      heuristicDet('nogoggles', 0.8, EV_GOGGLES),
    ]);
    const b = new SafetyAnalyzer();
    expect(b.analyze({ raw: positiveWins, now: 0, config }).persons[0].goggles).toBe('ok');
  });

  it('证据低于灵敏度门限 → unknown（不兜底缺失）；高灵敏度门限接受同一证据', () => {
    const raw = ppeFrame([heuristicDet('nogoggles', 0.5, EV_GOGGLES)]);
    const standard = configFor({ keys: ['goggles'], overrides: { goggles: { confirmSec: 0.2 } } });
    const standardAnalyzer = new SafetyAnalyzer();
    for (const now of [0, 500, 1000, 2000]) {
      const out = standardAnalyzer.analyze({ raw, now, config: standard });
      expect(out.persons[0].goggles).toBe('unknown');
      expect(out.events).toHaveLength(0);
    }

    const high = configFor({
      keys: ['goggles'],
      overrides: { goggles: { confirmSec: 0.2, cooldownSec: 5 } },
      sensitivity: 'high',
    });
    const highAnalyzer = new SafetyAnalyzer();
    expect(highAnalyzer.analyze({ raw, now: 0, config: high }).persons[0].goggles).toBe('missing');
    expect(highAnalyzer.analyze({ raw, now: 500, config: high }).events.map((event) => event.type)).toEqual([
      'goggles',
    ]);

    // 低灵敏度（0.65）：0.6 的负向证据被过滤 → unknown。
    const low = configFor({
      keys: ['goggles'],
      overrides: { goggles: { confirmSec: 0.2 } },
      sensitivity: 'low',
    });
    const lowRaw = ppeFrame([heuristicDet('nogoggles', 0.6, EV_GOGGLES)]);
    const lowOut = new SafetyAnalyzer().analyze({ raw: lowRaw, now: 0, config: low });
    expect(lowOut.persons[0].goggles).toBe('unknown');
    expect(lowOut.events).toHaveLength(0);
  });

  it('人物/面部/手部不可见或过小 → unknown，不兜底缺失', () => {
    const config = configFor({
      keys: ['goggles', 'gloves', 'mask'],
      overrides: {
        goggles: { confirmSec: 0.2 },
        gloves: { confirmSec: 0.2 },
        mask: { confirmSec: 0.2 },
      },
    });
    // 头/腕关键点都不可见。
    const invisible = ppeFrame([], makePose(PERSON_BOX, { headScore: 0.1, wristScore: 0.1 }));
    const analyzer = new SafetyAnalyzer();
    for (const now of [0, 500, 1000, 2000]) {
      const out = analyzer.analyze({ raw: invisible, now, config });
      expect(out.persons[0].goggles).toBe('unknown');
      expect(out.persons[0].gloves).toBe('unknown');
      expect(out.persons[0].mask).toBe('unknown');
      expect(out.events).toHaveLength(0);
    }

    // 只有头部不可见：手部可见 → 仅 gloves 兜底缺失。
    const headHidden = ppeFrame([], makePose(PERSON_BOX, { headScore: 0.1 }));
    const partial = new SafetyAnalyzer().analyze({ raw: headHidden, now: 0, config });
    expect(partial.persons[0].goggles).toBe('unknown');
    expect(partial.persons[0].mask).toBe('unknown');
    expect(partial.persons[0].gloves).toBe('missing');

    // 人物框高 0.12（>= 0.1 但 < 0.15 兜底阈值）→ 无证据时 unknown。
    const smallBox = box(0.4, 0.3, 0.15, 0.12);
    const small = frame([det('person', smallBox)], [makePose(smallBox)]);
    const smallOut = new SafetyAnalyzer().analyze({ raw: small, now: 0, config });
    expect(smallOut.persons[0].goggles).toBe('unknown');
    expect(smallOut.persons[0].gloves).toBe('unknown');
    expect(smallOut.persons[0].mask).toBe('unknown');
    expect(smallOut.events).toHaveLength(0);

    // 人物框高 < 0.1：所有 PPE 状态 unknown。
    const tinyBox = box(0.4, 0.4, 0.08, 0.08);
    const tiny = frame([det('person', tinyBox)], [makePose(tinyBox)]);
    const tinyOut = new SafetyAnalyzer().analyze({ raw: tiny, now: 0, config });
    expect(tinyOut.persons[0].goggles).toBe('unknown');
    expect(tinyOut.persons[0].gloves).toBe('unknown');
    expect(tinyOut.persons[0].mask).toBe('unknown');
  });

  it('证据在人物框 0.12 高时仍被采信（兜底阈值只管“无证据”情形）', () => {
    const smallBox = box(0.4, 0.3, 0.15, 0.12);
    const evidence = heuristicDet('nogoggles', 0.8, box(0.44, 0.32, 0.05, 0.03));
    const raw = frame([det('person', smallBox), evidence], [makePose(smallBox)]);
    const config = configFor({ keys: ['goggles'], overrides: { goggles: { confirmSec: 0.2 } } });
    const analyzer = new SafetyAnalyzer();
    const out = analyzer.analyze({ raw, now: 0, config });
    expect(out.persons[0].goggles).toBe('missing');
    expect(analyzer.analyze({ raw, now: 500, config }).events.map((event) => event.type)).toEqual(['goggles']);
  });

  it('规则未启用 / lite 档不支持 → unknown；behavior 档支持且无证据时兜底缺失', () => {
    const negative = ppeFrame([heuristicDet('nogoggles', 0.9, EV_GOGGLES)]);
    const disabledConfig = configFor({ keys: [] });
    const disabled = new SafetyAnalyzer().analyze({ raw: negative, now: 0, config: disabledConfig });
    expect(disabled.persons[0].goggles).toBe('unknown');
    expect(disabled.events).toHaveLength(0);

    const liteConfig = configFor({
      keys: ['goggles', 'gloves', 'mask'],
      overrides: { goggles: { confirmSec: 0.2 } },
      modelProfile: 'lite',
    });
    const liteAnalyzer = new SafetyAnalyzer();
    // lite 档不采信姿态与启发式 PPE 证据（无姿态支持）。
    const liteRaw = ppeFrame([
      heuristicDet('nogoggles', 0.9, EV_GOGGLES),
      heuristicDet('noglove', 0.9, EV_GLOVE),
      heuristicDet('nomask', 0.9, EV_MASK),
    ]);
    for (const now of [0, 500, 1000]) {
      const out = liteAnalyzer.analyze({ raw: liteRaw, now, config: liteConfig });
      expect(out.persons[0].goggles).toBe('unknown');
      expect(out.persons[0].gloves).toBe('unknown');
      expect(out.persons[0].mask).toBe('unknown');
      expect(out.events).toHaveLength(0);
    }

    const behaviorConfig = configFor({
      keys: ['goggles'],
      overrides: { goggles: { confirmSec: 0.2, cooldownSec: 5 } },
      modelProfile: 'behavior',
    });
    const behaviorAnalyzer = new SafetyAnalyzer();
    const behaviorRaw = ppeFrame([]);
    const b0 = behaviorAnalyzer.analyze({ raw: behaviorRaw, now: 0, config: behaviorConfig });
    expect(b0.persons[0].goggles).toBe('missing');
    expect(b0.persons[0].helmet).toBe('unknown');
    expect(b0.persons[0].vest).toBe('unknown');
    const b1 = behaviorAnalyzer.analyze({ raw: behaviorRaw, now: 500, config: behaviorConfig });
    expect(b1.events.map((event) => event.type)).toEqual(['goggles']);
  });

  it('schedule：时段外不触发且不累计确认计时，进入时段后从零开始', () => {
    const schedule: TimeWindow[] = [{ days: [1], start: '09:00', end: '17:00' }];
    const config = configFor({
      keys: ['goggles'],
      overrides: { goggles: { confirmSec: 1, cooldownSec: 60, schedule } },
    });
    const monday = (hour: number, minute: number, second = 0, ms = 0): number =>
      new Date(2026, 0, 5, hour, minute, second, ms).getTime();
    const raw = ppeFrame([]);
    const analyzer = new SafetyAnalyzer();
    expect(analyzer.analyze({ raw, now: monday(8, 59, 59), config }).events).toHaveLength(0);
    // 进入时段（09:00:00.5）才开始计时。
    expect(analyzer.analyze({ raw, now: monday(9, 0, 0, 500), config }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw, now: monday(9, 0, 1, 400), config }).events).toHaveLength(0);
    const triggered = analyzer.analyze({ raw, now: monday(9, 0, 1, 500), config });
    expect(triggered.events.map((event) => event.type)).toEqual(['goggles']);
    expect(triggered.events[0].startedAt).toBe(monday(9, 0, 0, 500));

    // 时段外（18:00）即使持续缺失也不触发。
    const outside = new SafetyAnalyzer();
    for (const now of [monday(18, 0), monday(18, 0, 1), monday(18, 0, 2), monday(18, 0, 3)]) {
      expect(outside.analyze({ raw, now, config }).events).toHaveLength(0);
    }
  });
});

/* ------------------------------------------------------------------ */
/* 车辆接近                                                            */
/* ------------------------------------------------------------------ */

describe('vehicle 车辆接近', () => {
  const PERSON_V = box(0.42, 0.2, 0.2, 0.7);

  function vehicleFrame(carX: number, carY: number, personBox: NormalizedBox = PERSON_V): VisionFrameResult {
    return frame([
      det('person', personBox, 0.9),
      det('car', box(carX, carY, 0.2, 0.2), 0.85),
    ]);
  }

  interface VehicleScenarioOptions {
    carX: number;
    proximity?: number;
    enabled?: boolean;
    modelProfile?: ModelProfile;
    yStep?: number;
    steps?: number;
    intervalMs?: number;
    confirmSec?: number;
  }

  function runVehicle(options: VehicleScenarioOptions): {
    outputs: AnalyzeOutput[];
    events: EventRecord[];
  } {
    const {
      carX,
      proximity,
      enabled = true,
      modelProfile,
      yStep = 0.04,
      steps = 4,
      intervalMs = 500,
      confirmSec = 1,
    } = options;
    const overrides: Partial<Record<RuleKey, Partial<RuleSettings>>> = {
      vehicle: {
        enabled,
        confirmSec,
        cooldownSec: 45,
        ...(proximity !== undefined ? { params: { proximity } } : {}),
      },
    };
    const config = configFor({ keys: enabled ? ['vehicle'] : [], overrides, modelProfile });
    const analyzer = new SafetyAnalyzer();
    const outputs: AnalyzeOutput[] = [];
    for (let i = 0; i <= steps; i++) {
      const now = i * intervalMs;
      // 车辆沿竖直方向匀速移动：与人员框水平间距恒定，纵向始终有重叠 → 框间距 = 水平间距。
      const carY = 0.1 + i * yStep;
      outputs.push(analyzer.analyze({ raw: vehicleFrame(carX, carY), now, config }));
    }
    return { outputs, events: allEvents(outputs) };
  }

  it('行驶车辆进入接近阈值并持续 confirmSec 后触发；事件保留人员 trackId 且 meta 记录类型/间距/速度', () => {
    // 人员框 x 0.42..0.62；车辆 x 0.17..0.37 → 近似框间距 0.05 ≤ 默认 0.06。
    const { events } = runVehicle({ carX: 0.17 });
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event.type).toBe('vehicle');
    expect(event.trackId).toBe(1);
    expect(event.severity).toBe('high');
    expect(event.startedAt).toBe(1000);
    expect(event.triggeredAt).toBe(2000);
    expect(event.meta?.vehicleType).toBe('car');
    expect(Number(event.meta?.gap)).toBeCloseTo(0.05, 3);
    expect(Number(event.meta?.proximity)).toBeCloseTo(0.06, 3);
    expect(Number(event.meta?.speed)).toBeGreaterThanOrEqual(EXTENDED_THRESHOLDS.vehicleMovingSpeed);
    expect(event.meta?.vehicleTrackId).toBe(1);
    expect(event.detail).toContain('行驶车辆（car）接近');
    expect(event.message).toBe(RULE_META.vehicle.speech);
  });

  it('静止车辆不触发（即使紧邻人员）', () => {
    const { events, outputs } = runVehicle({ carX: 0.17, yStep: 0, steps: 6 });
    expect(events).toHaveLength(0);
    expect(outputs[outputs.length - 1].persons).toHaveLength(1);
  });

  it('间距阈值：gap 等于 proximity 触发（含边界），略大于则不触发', () => {
    // carX=0.17 → gap 0.05；proximity 0.05 → 触发。
    expect(runVehicle({ carX: 0.17, proximity: 0.05 }).events).toHaveLength(1);
    // carX=0.16 → gap 0.06；proximity 0.05 → 不触发。
    expect(runVehicle({ carX: 0.16, proximity: 0.05 }).events).toHaveLength(0);
    // gap 0.06、proximity 0.06 恰好等于阈值 → 触发。
    expect(runVehicle({ carX: 0.16, proximity: 0.06 }).events).toHaveLength(1);
    // gap 0.061、proximity 0.06 → 不触发。
    expect(runVehicle({ carX: 0.159, proximity: 0.06 }).events).toHaveLength(0);
    // carX=0.1 → gap 0.12 > 默认 0.06，行驶也不触发。
    expect(runVehicle({ carX: 0.1, steps: 6 }).events).toHaveLength(0);
  });

  it('车辆快速移动时用中心距离兜底匹配（IoU 不足仍能跟踪并测速）', () => {
    // 每 0.5s 上移 0.15：相邻框 IoU≈0.14（<0.2），中心距 0.15（≤0.18）→ 中心匹配。
    const { events } = runVehicle({ carX: 0.17, yStep: 0.15, steps: 3 });
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('vehicle');
    expect(events[0].trackId).toBe(1);
    expect(events[0].meta?.vehicleType).toBe('car');
    expect(Number(events[0].meta?.speed)).toBeGreaterThanOrEqual(EXTENDED_THRESHOLDS.vehicleMovingSpeed);
  });

  it('规则关闭时不触发；lite / behavior 档仍支持车辆接近', () => {
    expect(runVehicle({ carX: 0.17, enabled: false }).events).toHaveLength(0);
    expect(runVehicle({ carX: 0.17, modelProfile: 'lite' }).events).toHaveLength(1);
    expect(runVehicle({ carX: 0.17, modelProfile: 'behavior' }).events).toHaveLength(1);
  });

  it('冷却期内不重复提醒（默认车辆冷却 45s）', () => {
    const analyzer = new SafetyAnalyzer();
    const config = configFor({
      keys: ['vehicle'],
      overrides: { vehicle: { enabled: true, confirmSec: 0.5, cooldownSec: 2 } },
    });
    const person = det('person', PERSON_V, 0.9);
    const times = [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000];
    const events: EventRecord[] = [];
    for (let i = 0; i < times.length; i++) {
      const now = times[i];
      // 车辆持续上移 0.04/0.5s（速度 EMA 在 t=1000 达到 0.06），与人员框间距保持 0.05。
      const car = det('car', box(0.17, 0.1 + i * 0.04, 0.2, 0.2), 0.85);
      const out = analyzer.analyze({ raw: frame([person, car]), now, config });
      events.push(...out.events);
    }
    // 速度 EMA：t=500 时 0.04（未达 0.06），t=1000 起 ≥0.06；confirm 0.5 → 首个事件在 1500；
    // 冷却 2s → 下一次在 3500。
    expect(events.map((event) => event.triggeredAt)).toEqual([1500, 3500]);
    for (const event of events) expect(event.trackId).toBe(1);
  });

  it('schedule：时段外不触发；时段内按 confirmSec 触发', () => {
    const schedule: TimeWindow[] = [{ days: [1], start: '09:00', end: '17:00' }];
    const overrides: Partial<Record<RuleKey, Partial<RuleSettings>>> = {
      vehicle: { enabled: true, confirmSec: 1, cooldownSec: 60, schedule },
    };
    const monday = (hour: number, minute: number, second = 0, ms = 0): number =>
      new Date(2026, 0, 5, hour, minute, second, ms).getTime();
    const run = (startAt: (i: number) => number): EventRecord[] => {
      const config = configFor({ keys: ['vehicle'], overrides });
      const analyzer = new SafetyAnalyzer();
      const events: EventRecord[] = [];
      for (let i = 0; i <= 4; i++) {
        const car = det('car', box(0.17, 0.1 + i * 0.04, 0.2, 0.2), 0.85);
        const raw = frame([det('person', PERSON_V, 0.9), car]);
        events.push(...analyzer.analyze({ raw, now: startAt(i), config }).events);
      }
      return events;
    };
    expect(run((i) => monday(18, 0) + i * 500)).toHaveLength(0);
    const inside = run((i) => monday(9, 0) + i * 500);
    expect(inside.map((event) => event.type)).toEqual(['vehicle']);
    expect(inside[0].triggeredAt).toBe(monday(9, 0, 2));
  });
});

/* ------------------------------------------------------------------ */
/* 人数超限                                                            */
/* ------------------------------------------------------------------ */

describe('occupancy 人数超限', () => {
  const LARGE_BOXES = [
    box(0.04, 0.2, 0.2, 0.6),
    box(0.34, 0.2, 0.2, 0.6),
    box(0.64, 0.2, 0.2, 0.6),
    box(0.8, 0.2, 0.12, 0.6),
  ];

  function personsFrame(boxes: NormalizedBox[]): VisionFrameResult {
    return frame(boxes.map((b, index) => det('person', b, 0.9 - index * 0.01)));
  }

  it('超过 limit 持续 confirmSec 触发场景事件（无 trackId）；回落至 limit 重新计时；冷却后再次提醒', () => {
    const config = configFor({
      keys: ['occupancy'],
      overrides: { occupancy: { enabled: true, confirmSec: 1, cooldownSec: 5, params: { limit: 2 } } },
    });
    const analyzer = new SafetyAnalyzer();
    const three = personsFrame(LARGE_BOXES.slice(0, 3));
    const two = personsFrame(LARGE_BOXES.slice(0, 2));
    const outputs: AnalyzeOutput[] = [];
    const sequence: Array<{ now: number; raw: VisionFrameResult }> = [
      { now: 0, raw: three },
      { now: 500, raw: two }, // 回落到 limit（=2）→ 清空确认计时
      { now: 1000, raw: three }, // 重新计时
      { now: 1500, raw: three },
      { now: 2000, raw: three }, // 持续 1s → 触发
      { now: 2500, raw: three }, // 冷却中
      { now: 7000, raw: three }, // 冷却结束（5s）→ 再次提醒
    ];
    for (const { now, raw } of sequence) outputs.push(analyzer.analyze({ raw, now, config }));
    const events = allEvents(outputs);
    expect(events.map((event) => event.type)).toEqual(['occupancy', 'occupancy']);
    expect(events.map((event) => event.triggeredAt)).toEqual([2000, 7000]);
    for (const event of events) {
      expect(event.trackId).toBeUndefined();
      expect('trackId' in event).toBe(false);
      expect(event.severity).toBe('high');
      expect(event.startedAt).toBe(1000);
      expect(event.cameraName).toBe('扩展规则测试工位');
      expect(event.meta?.count).toBe(3);
      expect(event.meta?.limit).toBe(2);
      expect(event.message).toBe(RULE_META.occupancy.speech);
      expect(event.title).toBe(RULE_META.occupancy.label);
      expect(event.detail).toContain('超过上限 2 人');
    }
    // 第一次触发时轨迹为 1..3；t=2500 后长时间无帧，t=7000 时旧轨迹已过期并重建为 4..6。
    expect(events[0].meta?.trackIds).toEqual([1, 2, 3]);
    expect(events[1].meta?.trackIds).toEqual([4, 5, 6]);
    expect(outputs[0].events).toHaveLength(0);
  });

  it('边界：人数 == limit 不触发；仅 1 人超过 limit=0 不可能（limit 最小 1）不触发', () => {
    const config = configFor({
      keys: ['occupancy'],
      overrides: { occupancy: { enabled: true, confirmSec: 0.2, cooldownSec: 60, params: { limit: 2 } } },
    });
    const analyzer = new SafetyAnalyzer();
    const two = personsFrame(LARGE_BOXES.slice(0, 2));
    let events = 0;
    for (const now of [0, 500, 1000, 2000]) {
      events += analyzer.analyze({ raw: two, now, config }).events.length;
    }
    expect(events).toBe(0);

    const single = personsFrame(LARGE_BOXES.slice(0, 1));
    const configOne = configFor({
      keys: ['occupancy'],
      overrides: { occupancy: { enabled: true, confirmSec: 0.2, cooldownSec: 60, params: { limit: 1 } } },
    });
    const oneAnalyzer = new SafetyAnalyzer();
    for (const now of [0, 500, 1000]) {
      expect(oneAnalyzer.analyze({ raw: single, now, config: configOne }).events).toHaveLength(0);
    }
  });

  it('过小人员（框高 < 10% 画面）不计入人数', () => {
    const smallBoxes = [
      box(0.04, 0.4, 0.06, 0.08),
      box(0.2, 0.4, 0.06, 0.08),
      box(0.36, 0.4, 0.06, 0.08),
      box(0.52, 0.4, 0.06, 0.08),
    ];
    const config = configFor({
      keys: ['occupancy'],
      overrides: { occupancy: { enabled: true, confirmSec: 0.2, cooldownSec: 60, params: { limit: 1 } } },
    });
    const analyzer = new SafetyAnalyzer();
    for (const now of [0, 500, 1000, 2000]) {
      const out = analyzer.analyze({ raw: personsFrame(smallBoxes), now, config });
      expect(out.persons).toHaveLength(4);
      expect(out.events).toHaveLength(0);
    }
  });

  it('全局计时器与冷却随 reset() 清空（切换来源/会话）；不同人员轨迹不各自计时', () => {
    const config = configFor({
      keys: ['occupancy'],
      overrides: { occupancy: { enabled: true, confirmSec: 1, cooldownSec: 60, params: { limit: 2 } } },
    });
    const analyzer = new SafetyAnalyzer();
    const three = personsFrame(LARGE_BOXES.slice(0, 3));
    // t=0 开始计时；t=500 重置 → 旧计时与轨迹全部清空。
    analyzer.analyze({ raw: three, now: 0, config });
    analyzer.analyze({ raw: three, now: 500, config });
    analyzer.reset();
    // 重置后重新开始计时（不会因旧的 firstBadAt 在 t=1000 立即触发）。
    expect(analyzer.analyze({ raw: three, now: 5000, config }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: three, now: 5999, config }).events).toHaveLength(0);
    const out = analyzer.analyze({ raw: three, now: 6000, config });
    expect(out.events.map((event) => event.type)).toEqual(['occupancy']);
    expect(out.events[0].startedAt).toBe(5000);
    expect(out.events[0].trackId).toBeUndefined();

    // 触发后立刻 reset：冷却也清空，再次持续 confirmSec 即可重新提醒（不沿用旧冷却）。
    analyzer.reset();
    expect(analyzer.analyze({ raw: three, now: 7000, config }).events).toHaveLength(0);
    const again = analyzer.analyze({ raw: three, now: 8000, config });
    expect(again.events.map((event) => event.type)).toEqual(['occupancy']);
    expect(again.events[0].triggeredAt).toBe(8000);
    expect(again.events[0].startedAt).toBe(7000);
  });

  it('规则关闭 / 时段外不触发；lite 档（无姿态）仍可计数', () => {
    const three = personsFrame(LARGE_BOXES.slice(0, 3));
    const disabled = new SafetyAnalyzer();
    const disabledConfig = configFor({
      keys: [],
      overrides: { occupancy: { enabled: false } },
      modelProfile: 'lite',
    });
    for (const now of [0, 1000, 2000]) {
      expect(disabled.analyze({ raw: three, now, config: disabledConfig }).events).toHaveLength(0);
    }

    const schedule: TimeWindow[] = [{ days: [1], start: '09:00', end: '17:00' }];
    const scheduled = configFor({
      keys: ['occupancy'],
      overrides: {
        occupancy: { enabled: true, confirmSec: 1, cooldownSec: 60, params: { limit: 2 }, schedule },
      },
    });
    const monday = (hour: number, minute: number, second = 0): number =>
      new Date(2026, 0, 5, hour, minute, second).getTime();
    const scheduledAnalyzer = new SafetyAnalyzer();
    for (const now of [monday(18, 0), monday(18, 0, 1), monday(18, 0, 2)]) {
      expect(scheduledAnalyzer.analyze({ raw: three, now, config: scheduled }).events).toHaveLength(0);
    }
    expect(scheduledAnalyzer.analyze({ raw: three, now: monday(9, 0), config: scheduled }).events).toHaveLength(0);
    expect(scheduledAnalyzer.analyze({ raw: three, now: monday(9, 0, 1), config: scheduled }).events.map((e) => e.type)).toEqual([
      'occupancy',
    ]);

    const lite = new SafetyAnalyzer();
    const liteConfig = configFor({
      keys: ['occupancy'],
      overrides: { occupancy: { enabled: true, confirmSec: 1, cooldownSec: 60, params: { limit: 2 } } },
      modelProfile: 'lite',
    });
    expect(lite.analyze({ raw: three, now: 0, config: liteConfig }).events).toHaveLength(0);
    expect(lite.analyze({ raw: three, now: 1000, config: liteConfig }).events.map((e) => e.type)).toEqual([
      'occupancy',
    ]);
  });
});

/* ------------------------------------------------------------------ */
/* 火焰 / 烟雾（场景级）                                               */
/* ------------------------------------------------------------------ */

describe('fire / smoke 场景级启发式事件', () => {
  const fireBox = box(0.3, 0.3, 0.1, 0.1);
  const smokeBox = box(0.6, 0.25, 0.12, 0.12);

  function sceneFrame(fireScore?: number, smokeScore?: number, extra: RawDetection[] = []): VisionFrameResult {
    const dets: RawDetection[] = [...extra];
    if (fireScore !== undefined) dets.push(heuristicDet('fire', fireScore, fireBox));
    if (smokeScore !== undefined) dets.push(heuristicDet('smoke', smokeScore, smokeBox));
    return frame(dets);
  }

  it('证据达到门限且持续 confirmSec → 触发场景事件（无 trackId），meta 记录分数/门限', () => {
    const config = configFor({
      keys: ['fire', 'smoke'],
      overrides: {
        fire: { enabled: true, confirmSec: 1, cooldownSec: 5 },
        smoke: { enabled: true, confirmSec: 1, cooldownSec: 5 },
      },
    });
    const analyzer = new SafetyAnalyzer();
    const raw = sceneFrame(0.8, 0.75);
    expect(analyzer.analyze({ raw, now: 0, config }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw, now: 999, config }).events).toHaveLength(0);
    const out = analyzer.analyze({ raw, now: 1000, config });
    expect(out.events.map((event) => event.type)).toEqual(['fire', 'smoke']);
    for (const event of out.events) {
      expect(event.trackId).toBeUndefined();
      expect('trackId' in event).toBe(false);
      expect(event.severity).toBe('high');
      expect(event.startedAt).toBe(0);
      expect(event.triggeredAt).toBe(1000);
      expect(event.cameraId).toBe('cam-ext');
      expect(event.meta?.threshold).toBe(0.55);
      expect(event.message).toBe(RULE_META[event.type].speech);
      expect(event.title).toBe(RULE_META[event.type].label);
    }
    expect(out.events[0].meta?.confidence).toBe(0.8);
    expect(out.events[0].detail).toContain('0.80');
    expect(out.events[1].meta?.confidence).toBe(0.75);
    expect(out.events[1].detail).toContain('0.75');
  });

  it('人物存在时火焰/烟雾仍是场景事件（省略 trackId）；不依赖人员可见性', () => {
    const config = configFor({
      keys: ['fire'],
      overrides: { fire: { enabled: true, confirmSec: 0.2, cooldownSec: 5 } },
    });
    const raw = sceneFrame(0.8, undefined, [det('person', PERSON_BOX)]);
    const analyzer = new SafetyAnalyzer();
    const out = analyzer.analyze({ raw, now: 0, config });
    expect(out.persons).toHaveLength(1);
    expect(out.events).toHaveLength(0);
    const triggered = analyzer.analyze({ raw, now: 500, config });
    expect(triggered.events.map((event) => event.type)).toEqual(['fire']);
    expect(triggered.events[0].trackId).toBeUndefined();
    expect('trackId' in triggered.events[0]).toBe(false);
  });

  it('低于灵敏度门限的证据不触发；灵敏度：low 0.65 / standard 0.55 / high 0.45', () => {
    const run = (score: number, sensitivity: Sensitivity): EventRecord[] => {
      const config = configFor({
        keys: ['fire'],
        overrides: { fire: { enabled: true, confirmSec: 0.2, cooldownSec: 60 } },
        sensitivity,
      });
      const analyzer = new SafetyAnalyzer();
      const raw = sceneFrame(score);
      const events: EventRecord[] = [];
      for (const now of [0, 500, 1000]) events.push(...analyzer.analyze({ raw, now, config }).events);
      return events;
    };
    expect(run(0.5, 'standard')).toHaveLength(0);
    expect(run(0.5, 'low')).toHaveLength(0);
    expect(run(0.5, 'high')).toHaveLength(1);
    expect(run(0.6, 'low')).toHaveLength(0);
    expect(run(0.6, 'standard')).toHaveLength(1);
    expect(run(0.7, 'low')).toHaveLength(1);
  });

  it('证据中断会清空确认计时；规则关闭/时段外不触发；lite 档支持', () => {
    const config = configFor({
      keys: ['fire'],
      overrides: { fire: { enabled: true, confirmSec: 1, cooldownSec: 60 } },
    });
    const analyzer = new SafetyAnalyzer();
    const withFire = sceneFrame(0.8);
    const noFire = frame([]);
    expect(analyzer.analyze({ raw: withFire, now: 0, config }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: withFire, now: 500, config }).events).toHaveLength(0);
    // t=1000 证据消失 → 清空计时。
    expect(analyzer.analyze({ raw: noFire, now: 1000, config }).events).toHaveLength(0);
    // 重新出现：计时从 1500 开始，t=2000 仅 500ms → 不触发；t=2500 才满 1s。
    expect(analyzer.analyze({ raw: withFire, now: 1500, config }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: withFire, now: 2000, config }).events).toHaveLength(0);
    const out = analyzer.analyze({ raw: withFire, now: 2500, config });
    expect(out.events.map((event) => event.type)).toEqual(['fire']);
    expect(out.events[0].startedAt).toBe(1500);

    // 规则关闭：即使证据长期存在也不触发。
    const disabledConfig = configFor({ keys: [] });
    const disabled = new SafetyAnalyzer();
    for (const now of [0, 1000, 2000, 3000]) {
      expect(disabled.analyze({ raw: withFire, now, config: disabledConfig }).events).toHaveLength(0);
    }

    // 时段外不触发；时段内正常触发。
    const schedule: TimeWindow[] = [{ days: [1], start: '09:00', end: '17:00' }];
    const scheduled = configFor({
      keys: ['fire'],
      overrides: { fire: { enabled: true, confirmSec: 1, cooldownSec: 60, schedule } },
    });
    const monday = (hour: number, minute: number, second = 0): number =>
      new Date(2026, 0, 5, hour, minute, second).getTime();
    const scheduledAnalyzer = new SafetyAnalyzer();
    for (const now of [monday(18, 0), monday(18, 0, 1), monday(18, 0, 2)]) {
      expect(scheduledAnalyzer.analyze({ raw: withFire, now, config: scheduled }).events).toHaveLength(0);
    }
    expect(scheduledAnalyzer.analyze({ raw: withFire, now: monday(9, 0), config: scheduled }).events).toHaveLength(0);
    expect(scheduledAnalyzer.analyze({ raw: withFire, now: monday(9, 0, 1), config: scheduled }).events.map((e) => e.type)).toEqual([
      'fire',
    ]);

    // lite / behavior 档均支持 fire/smoke。
    for (const modelProfile of ['lite', 'behavior'] as ModelProfile[]) {
      const profileConfig = configFor({
        keys: ['fire'],
        overrides: { fire: { enabled: true, confirmSec: 0.2, cooldownSec: 60 } },
        modelProfile,
      });
      const profileAnalyzer = new SafetyAnalyzer();
      expect(profileAnalyzer.analyze({ raw: withFire, now: 0, config: profileConfig }).events).toHaveLength(0);
      expect(profileAnalyzer.analyze({ raw: withFire, now: 500, config: profileConfig }).events.map((e) => e.type)).toEqual([
        'fire',
      ]);
    }
  });

  it('fire 与 smoke 独立计时/冷却；仅启用 fire 时 smoke 证据不触发', () => {
    const fireOnly = configFor({
      keys: ['fire'],
      overrides: { fire: { enabled: true, confirmSec: 0.2, cooldownSec: 60 } },
    });
    const both = sceneFrame(0.8, 0.8);
    const fireOnlyAnalyzer = new SafetyAnalyzer();
    expect(fireOnlyAnalyzer.analyze({ raw: both, now: 0, config: fireOnly }).events).toHaveLength(0);
    const onlyFire = fireOnlyAnalyzer.analyze({ raw: both, now: 500, config: fireOnly });
    expect(onlyFire.events.map((event) => event.type)).toEqual(['fire']);

    // fire 冷却 2s、smoke 冷却 0.5s：fire 不重复、smoke 冷却后可再次提醒。
    const config = configFor({
      keys: ['fire', 'smoke'],
      overrides: {
        fire: { enabled: true, confirmSec: 0.2, cooldownSec: 2 },
        smoke: { enabled: true, confirmSec: 0.2, cooldownSec: 0.5 },
      },
    });
    const analyzer = new SafetyAnalyzer();
    const events: EventRecord[] = [];
    for (const now of [0, 200, 400, 700, 1200, 2200, 2300]) {
      events.push(...analyzer.analyze({ raw: both, now, config }).events);
    }
    const fireTimes = events.filter((event) => event.type === 'fire').map((event) => event.triggeredAt);
    const smokeTimes = events.filter((event) => event.type === 'smoke').map((event) => event.triggeredAt);
    // fire: 首次 200，冷却 2s → 2200 再次；smoke: 首次 200，冷却 0.5s → 700 再次，1200 再次，2200 再次。
    expect(fireTimes).toEqual([200, 2200]);
    expect(smokeTimes).toEqual([200, 700, 1200, 2200]);
  });
});

/* ------------------------------------------------------------------ */
/* 默认配置与阈值快照                                                  */
/* ------------------------------------------------------------------ */

describe('扩展规则默认关闭与阈值快照', () => {
  it('默认配置：新规则全部关闭 → 不产生扩展事件，PersonAnalysis 新字段为 unknown', () => {
    const rules = cloneRules();
    const config: AnalyzerConfig = { ...CAMERA, zones: [], rules, sensitivity: 'standard' };
    const analyzer = new SafetyAnalyzer();
    // 人员 + 合规帽/背心（避免基础规则告警）+ 负向 PPE 证据 + 三辆行驶车辆 + 火焰/烟雾证据。
    const raw = (carY: number): VisionFrameResult =>
      frame(
        [
          det('person', PERSON_BOX, 0.9),
          det('hat', box(0.43, 0.12, 0.1, 0.08), 0.9, 'ppe'),
          det('vest', box(0.38, 0.3, 0.18, 0.3), 0.9, 'ppe'),
          det('car', box(0.17, carY, 0.2, 0.2), 0.85),
          heuristicDet('nogoggles', 0.9, EV_GOGGLES),
          heuristicDet('noglove', 0.9, EV_GLOVE),
          heuristicDet('nomask', 0.9, EV_MASK),
          heuristicDet('fire', 0.9, box(0.3, 0.3, 0.1, 0.1)),
          heuristicDet('smoke', 0.9, box(0.6, 0.25, 0.12, 0.12)),
        ],
        [makePose()],
      );
    for (let i = 0; i <= 4; i++) {
      const out = analyzer.analyze({ raw: raw(0.1 + i * 0.04), now: i * 500, config });
      expect(out.events).toHaveLength(0);
      expect(out.persons[0].goggles).toBe('unknown');
      expect(out.persons[0].gloves).toBe('unknown');
      expect(out.persons[0].mask).toBe('unknown');
      expect(out.persons[0].helmet).toBe('ok');
      expect(out.persons[0].vest).toBe('ok');
    }
  });

  it('旧格式配置缺省 params：occupancy 回退默认上限 4、vehicle 回退默认间距 0.06', () => {
    // 旧配置（T1 契约之前保存）没有 occupancy.params / vehicle.params；分析器应安全回退默认值。
    const fiveBoxes = [
      box(0.02, 0.2, 0.16, 0.6),
      box(0.2, 0.2, 0.16, 0.6),
      box(0.38, 0.2, 0.16, 0.6),
      box(0.56, 0.2, 0.16, 0.6),
      box(0.74, 0.2, 0.16, 0.6),
    ];
    const fiveFrame = frame(fiveBoxes.map((b, index) => det('person', b, 0.9 - index * 0.01)));
    const fourFrame = frame(fiveBoxes.slice(0, 4).map((b, index) => det('person', b, 0.9 - index * 0.01)));
    const occupancyConfig = configFor({
      keys: ['occupancy'],
      overrides: { occupancy: { enabled: true, confirmSec: 0.2, cooldownSec: 60, params: undefined } },
    });
    const occupancyAnalyzer = new SafetyAnalyzer();
    // 4 人（=默认上限 4）→ 不触发；后续 5 人超过默认上限 4 → 持续 confirmSec 后触发。
    for (const now of [0, 500, 1000]) {
      expect(occupancyAnalyzer.analyze({ raw: fourFrame, now, config: occupancyConfig }).events).toHaveLength(0);
    }
    expect(occupancyAnalyzer.analyze({ raw: fiveFrame, now: 1500, config: occupancyConfig }).events).toHaveLength(0);
    const occOut = occupancyAnalyzer.analyze({ raw: fiveFrame, now: 1800, config: occupancyConfig });
    expect(occOut.events.map((event) => event.type)).toEqual(['occupancy']);
    expect(occOut.events[0].meta?.limit).toBe(4);
    expect(occOut.events[0].meta?.count).toBe(5);
    expect(occOut.events[0].startedAt).toBe(1500);

    // 车辆：无 params → 默认 proximity 0.06。gap 0.05 触发；gap 0.12 不触发。
    const vehicleConfig = configFor({
      keys: ['vehicle'],
      overrides: { vehicle: { enabled: true, confirmSec: 1, cooldownSec: 45, params: undefined } },
    });
    const run = (carX: number): EventRecord[] => {
      const analyzer = new SafetyAnalyzer();
      const events: EventRecord[] = [];
      for (let i = 0; i <= 4; i++) {
        const raw = frame([
          det('person', box(0.42, 0.2, 0.2, 0.7), 0.9),
          det('car', box(carX, 0.1 + i * 0.04, 0.2, 0.2), 0.85),
        ]);
        events.push(...analyzer.analyze({ raw, now: i * 500, config: vehicleConfig }).events);
      }
      return events;
    };
    const near = run(0.17);
    expect(near.map((event) => event.type)).toEqual(['vehicle']);
    expect(near[0].meta?.proximity).toBe(0.06);
    expect(run(0.1)).toHaveLength(0);
  });

  it('阈值快照：车辆/启发式/人数默认参数与 T1 契约一致（默认关闭）', () => {
    expect(EXTENDED_THRESHOLDS.vehicleMovingSpeed).toBe(0.06);
    expect(EXTENDED_THRESHOLDS.vehicleTrackIouMatch).toBe(0.2);
    expect(EXTENDED_THRESHOLDS.vehicleCenterMatch).toBe(0.18);
    expect(EXTENDED_THRESHOLDS.heuristicMinPersonHeight).toBe(0.15);
    expect(EXTENDED_THRESHOLDS.defaultOccupancyLimit).toBe(4);
    expect(EXTENDED_THRESHOLDS.defaultVehicleProximity).toBe(0.06);
    const rules = cloneRules();
    for (const key of ['goggles', 'gloves', 'mask', 'occupancy', 'vehicle', 'fire', 'smoke'] as RuleKey[]) {
      expect(rules[key].enabled).toBe(false);
    }
    // 默认 params 与边界：limit 4、proximity 0.06（供 UI/测试引用）。
    expect(rules.occupancy.params?.limit).toBe(4);
    expect(rules.vehicle.params?.proximity).toBe(0.06);
  });
});
