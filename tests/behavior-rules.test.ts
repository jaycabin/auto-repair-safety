/**
 * 行为规则（running / sleeping / climbing / smoking）启发式测试：
 * - 每条规则在受控姿态/轨迹序列下都能触发，且不早于 confirmSec、冷却期内不重复；
 * - 阈值边界与反例（普通步行、手放下、手机占用、车下作业区、默认关闭）；
 * - 模型档位与规则可用性（lite/behavior 不产生缺模型规则事件）；
 * - 基础 5 条规则在默认配置下保持原逻辑。
 */
import { describe, expect, it } from 'vitest';
import {
  BEHAVIOR_THRESHOLDS,
  SafetyAnalyzer,
  isRuleSupportedByProfile,
  supportedRulesForProfile,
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
  VisionFrameResult,
  Zone,
} from '../src/shared/types';

const CAMERA = { cameraId: 'cam-behavior', cameraName: '行为测试工位' };

const STAND_BOX: NormalizedBox = { x: 0.35, y: 0.1, w: 0.22, h: 0.8 };
const SIT_BOX: NormalizedBox = { x: 0.35, y: 0.12, w: 0.24, h: 0.5 };

const ZONE_ALL: Zone = {
  id: 'z-undercar-all',
  name: '举升机下方',
  kind: 'undercar',
  enabled: true,
  points: [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ],
};

function boxAt(x: number, y: number, w: number, h: number): NormalizedBox {
  return { x, y, w, h };
}

function det(
  label: string,
  box: NormalizedBox,
  score = 0.9,
  model: RawDetection['model'] = 'coco',
): RawDetection {
  return { model, label, score, box };
}

type PoseLayout = 'standing' | 'sitting' | 'climbing' | 'smoking' | 'arms-raised';

/**
 * 受控姿态：所有关键点都以 box 相对坐标给出。
 * - standing：直立、双脚落地（默认姿势，速度足够时会被分类为 walking）
 * - sitting：坐姿（膝弯、髋低、踝部下降约 0.33×box.h → posture=sitting）
 * - climbing：双腕高于肩部且至少一腕高于头部参考点
 * - smoking：右腕靠近鼻部且屈肘
 * - arms-raised：双腕抬到肩部上方但未超过头部（攀爬反例）
 */
function makePose(box: NormalizedBox, layout: PoseLayout): RawPose {
  const kps: Keypoint[] = Array.from({ length: 17 }, () => ({
    x: box.x + box.w / 2,
    y: box.y + box.h / 2,
    score: 0,
  }));
  const set = (index: number, rx: number, ry: number, score = 0.9): void => {
    kps[index] = { x: box.x + rx * box.w, y: box.y + ry * box.h, score };
  };

  // 基础站姿：直立躯干、直腿、双手自然下垂。
  set(0, 0.5, 0.1);
  set(1, 0.47, 0.08);
  set(2, 0.53, 0.08);
  set(3, 0.44, 0.09);
  set(4, 0.56, 0.09);
  set(5, 0.4, 0.28);
  set(6, 0.6, 0.28);
  set(7, 0.36, 0.42);
  set(8, 0.64, 0.42);
  set(9, 0.35, 0.55);
  set(10, 0.65, 0.55);
  set(11, 0.42, 0.55);
  set(12, 0.58, 0.55);
  set(13, 0.44, 0.75);
  set(14, 0.56, 0.75);
  set(15, 0.45, 0.95);
  set(16, 0.55, 0.95);

  if (layout === 'sitting') {
    // 躯干直立、髋部降到 0.45h、膝前伸、踝部只比髋低约 0.33h → posture=sitting。
    set(5, 0.4, 0.22);
    set(6, 0.6, 0.22);
    set(7, 0.35, 0.36);
    set(8, 0.65, 0.36);
    set(9, 0.38, 0.46);
    set(10, 0.62, 0.46);
    set(11, 0.42, 0.45);
    set(12, 0.58, 0.45);
    set(13, 0.72, 0.56);
    set(14, 0.78, 0.56);
    set(15, 0.55, 0.78);
    set(16, 0.65, 0.78);
  } else if (layout === 'climbing') {
    // 双腕抬到头部以上（y 更小）。
    set(7, 0.38, 0.22);
    set(8, 0.62, 0.22);
    set(9, 0.4, 0.06);
    set(10, 0.6, 0.08);
  } else if (layout === 'smoking') {
    // 右臂屈肘把手抬到鼻部附近；左臂仍在身侧。
    set(8, 0.64, 0.3);
    set(10, 0.52, 0.12);
  } else if (layout === 'arms-raised') {
    // 双腕高于肩部（0.28）但仅到 0.20，未超过头部参考点（约 0.088）。
    set(7, 0.38, 0.2);
    set(8, 0.62, 0.2);
    set(9, 0.4, 0.2);
    set(10, 0.6, 0.2);
  }

  return { score: 0.9, box, keypoints: kps };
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

function makeConfig(
  overrides: Partial<Record<RuleKey, Partial<RuleSettings>>> = {},
  zones: Zone[] = [],
  modelProfile?: ModelProfile,
): AnalyzerConfig {
  const rules = cloneRules();
  for (const key of RULE_KEYS) {
    const override = overrides[key];
    if (override) rules[key] = { ...rules[key], ...override };
  }
  return {
    ...CAMERA,
    zones,
    rules,
    sensitivity: 'standard',
    ...(modelProfile ? { modelProfile } : {}),
  };
}

function disableAllExcept(except: RuleKey[]): Partial<Record<RuleKey, Partial<RuleSettings>>> {
  const out: Partial<Record<RuleKey, Partial<RuleSettings>>> = {};
  for (const key of RULE_KEYS) {
    if (!except.includes(key)) out[key] = { enabled: false };
  }
  return out;
}

/** 仅启用指定规则（其余全部关闭），可附带阈值覆盖。 */
function configFor(
  keys: RuleKey[],
  overrides: Partial<Record<RuleKey, Partial<RuleSettings>>> = {},
  zones: Zone[] = [],
  modelProfile?: ModelProfile,
): AnalyzerConfig {
  const changes = disableAllExcept(keys);
  // 行为规则默认关闭：仅“不禁用”不够，必须显式开启。
  for (const key of keys) changes[key] = { ...(changes[key] ?? {}), enabled: true };
  return makeConfig({ ...changes, ...overrides }, zones, modelProfile);
}

interface TimedOutput {
  now: number;
  out: AnalyzeOutput;
}

function runFrames(
  analyzer: SafetyAnalyzer,
  config: AnalyzerConfig,
  sequence: Array<{ now: number; raw: VisionFrameResult }>,
): TimedOutput[] {
  return sequence.map(({ now, raw }) => ({
    now,
    out: analyzer.analyze({ raw, now, config }),
  }));
}

function allEvents(outputs: TimedOutput[]): EventRecord[] {
  return outputs.flatMap(({ out }) => out.events);
}

function eventTimes(outputs: TimedOutput[], type: RuleKey): number[] {
  return allEvents(outputs)
    .filter((event) => event.type === type)
    .map((event) => event.triggeredAt);
}

describe('running（奔跑启发式）', () => {
  it('持续快速移动：达到 confirm 后触发，冷却期内不重复', () => {
    const analyzer = new SafetyAnalyzer();
    const config = configFor(['running']);
    const sequence: Array<{ now: number; raw: VisionFrameResult }> = [];
    // 每 50ms 移动 0.03 归一化宽度 → 约 0.6 归一化/秒；EMA 在 t=150ms 越过 0.5。
    for (let i = 0; i <= 22; i++) {
      const t = i * 50;
      const box = boxAt(0.03 * i, 0.12, 0.26, 0.7);
      sequence.push({
        now: t,
        raw: frame([det('person', box)], [makePose(box, 'standing')]),
      });
    }
    const before = runFrames(analyzer, config, sequence);
    expect(allEvents(before)).toHaveLength(0);
    expect(before.find((entry) => entry.now === 150)?.out.persons[0]?.posture).toBe('walking');

    const at1150 = analyzer.analyze({
      now: 1150,
      raw: frame(
        [det('person', boxAt(0.69, 0.12, 0.26, 0.7))],
        [makePose(boxAt(0.69, 0.12, 0.26, 0.7), 'standing')],
      ),
      config,
    });
    expect(at1150.events).toHaveLength(1);
    const event = at1150.events[0];
    expect(event.type).toBe('running');
    expect(event.startedAt).toBe(150);
    expect(event.triggeredAt).toBe(1150);
    expect(event.severity).toBe(RULE_META.running.severity);
    expect(event.message).toBe(RULE_META.running.speech);
    expect(event.detail).toContain('持续快速移动');
    expect(event.meta?.threshold).toBe(BEHAVIOR_THRESHOLDS.runSpeed);
    expect(Number(event.meta?.speed)).toBeGreaterThanOrEqual(BEHAVIOR_THRESHOLDS.runSpeed);

    // 50ms 后仍满足条件但处于 30s 冷却期 → 不重复。
    const at1200 = analyzer.analyze({
      now: 1200,
      raw: frame(
        [det('person', boxAt(0.72, 0.12, 0.26, 0.7))],
        [makePose(boxAt(0.72, 0.12, 0.26, 0.7), 'standing')],
      ),
      config,
    });
    expect(at1200.events).toHaveLength(0);
  });

  it('普通步行速度（约 0.25 归一化/秒）不触发奔跑', () => {
    const analyzer = new SafetyAnalyzer();
    const config = configFor(['running']);
    for (let i = 0; i <= 20; i++) {
      const box = boxAt(0.025 * i, 0.12, 0.26, 0.7);
      const out = analyzer.analyze({
        now: i * 100,
        raw: frame([det('person', box)], [makePose(box, 'standing')]),
        config,
      });
      expect(out.events).toHaveLength(0);
    }
  });
});

describe('sleeping（疑似睡岗启发式）', () => {
  it('坐姿基本静止 10 秒后触发；未达确认与冷却期内不重复', () => {
    const analyzer = new SafetyAnalyzer();
    const config = configFor(['sleeping']);
    const raw = frame([det('person', SIT_BOX)], [makePose(SIT_BOX, 'sitting')]);
    // 每 1s 一帧，保证轨迹不因 >2.5s 无观测而过期；确认时长为 10s。
    const times = [
      0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 10500,
    ];
    const outputs = runFrames(
      analyzer,
      config,
      times.map((now) => ({ now, raw })),
    );
    const byTime = new Map(outputs.map((entry) => [entry.now, entry.out]));
    expect(byTime.get(0)?.persons[0]?.posture).toBe('sitting');
    expect(eventTimes(outputs, 'sleeping')).toEqual([10000]);
    expect(byTime.get(9000)?.events).toHaveLength(0);
    expect(byTime.get(10500)?.events).toHaveLength(0);

    const event = byTime.get(10000)?.events[0];
    expect(event?.type).toBe('sleeping');
    expect(event?.startedAt).toBe(0);
    expect(event?.triggeredAt).toBe(10000);
    expect(event?.severity).toBe(RULE_META.sleeping.severity);
    expect(event?.detail).toContain('坐姿');
    expect(event?.detail).toContain('基本静止');
    expect(event?.meta?.posture).toBe('sitting');
    expect(event?.meta?.threshold).toBe(BEHAVIOR_THRESHOLDS.sleepMaxSpeed);
    expect(event?.meta?.phone).toBe(false);
  });

  it('车下作业区内不触发睡岗（避免把正常车下蹲/坐姿当睡岗）', () => {
    const analyzer = new SafetyAnalyzer();
    const config = configFor(['sleeping'], {}, [ZONE_ALL]);
    const raw = frame([det('person', SIT_BOX)], [makePose(SIT_BOX, 'sitting')]);
    const outputs = runFrames(
      analyzer,
      config,
      [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000].map(
        (now) => ({ now, raw }),
      ),
    );
    expect(allEvents(outputs)).toHaveLength(0);
    expect(outputs[outputs.length - 1].out.persons[0]?.underCar).toBe(true);
  });

  it('检测到手机时不触发睡岗', () => {
    const analyzer = new SafetyAnalyzer();
    const config = configFor(['sleeping']);
    const raw = frame(
      [det('person', SIT_BOX), det('cell phone', boxAt(0.4, 0.3, 0.06, 0.08))],
      [makePose(SIT_BOX, 'sitting')],
    );
    const outputs = runFrames(
      analyzer,
      config,
      [0, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12000].map(
        (now) => ({ now, raw }),
      ),
    );
    expect(allEvents(outputs)).toHaveLength(0);
    expect(outputs[outputs.length - 1].out.persons[0]?.phone).toBe(true);
  });
});

describe('climbing（疑似攀爬启发式）', () => {
  it('双腕高于肩部并上探过头部：确认 1.2 秒触发，冷却后可再次提醒', () => {
    const analyzer = new SafetyAnalyzer();
    const config = configFor(['climbing'], {
      climbing: { enabled: true, confirmSec: 1.2, cooldownSec: 3 },
    });
    const raw = frame([det('person', STAND_BOX)], [makePose(STAND_BOX, 'climbing')]);
    const outputs = runFrames(
      analyzer,
      config,
      [0, 600, 1200, 1500, 2500, 4200].map((now) => ({ now, raw })),
    );
    expect(eventTimes(outputs, 'climbing')).toEqual([1200, 4200]);
    const events = allEvents(outputs);
    expect(events[0].startedAt).toBe(0);
    expect(events[0].triggeredAt).toBe(1200);
    expect(events[0].severity).toBe(RULE_META.climbing.severity);
    expect(events[0].detail).toContain('双腕高于肩部');
    expect(Number(events[0].meta?.leftWristY)).toBeLessThan(Number(events[0].meta?.headY));
    expect(Number(events[0].meta?.rightWristY)).toBeLessThan(Number(events[0].meta?.headY));
    expect(events[1].triggeredAt).toBe(4200);
    expect(events[1].startedAt).toBe(0);
  });

  it('双手下垂或仅抬到肩部以下不触发；车下作业区不触发', () => {
    const downAnalyzer = new SafetyAnalyzer();
    const downRaw = frame([det('person', STAND_BOX)], [makePose(STAND_BOX, 'standing')]);
    const down = runFrames(
      downAnalyzer,
      configFor(['climbing']),
      [0, 600, 1200, 1800].map((now) => ({ now, raw: downRaw })),
    );
    expect(allEvents(down)).toHaveLength(0);

    const raisedAnalyzer = new SafetyAnalyzer();
    const raisedRaw = frame([det('person', STAND_BOX)], [makePose(STAND_BOX, 'arms-raised')]);
    const raised = runFrames(
      raisedAnalyzer,
      configFor(['climbing']),
      [0, 600, 1200, 1800].map((now) => ({ now, raw: raisedRaw })),
    );
    expect(allEvents(raised)).toHaveLength(0);

    const underCarAnalyzer = new SafetyAnalyzer();
    const climbingRaw = frame([det('person', STAND_BOX)], [makePose(STAND_BOX, 'climbing')]);
    const underCar = runFrames(
      underCarAnalyzer,
      configFor(['climbing'], {}, [ZONE_ALL]),
      [0, 600, 1200, 2400].map((now) => ({ now, raw: climbingRaw })),
    );
    expect(allEvents(underCar)).toHaveLength(0);
    expect(underCar[underCar.length - 1].out.persons[0]?.underCar).toBe(true);
  });
});

describe('smoking（疑似吸烟启发式）', () => {
  it('手部靠近口鼻持续 2 秒触发；冷却期内不重复', () => {
    const analyzer = new SafetyAnalyzer();
    const config = configFor(['smoking']);
    const raw = frame([det('person', STAND_BOX)], [makePose(STAND_BOX, 'smoking')]);
    const outputs = runFrames(
      analyzer,
      config,
      [0, 1000, 1900, 2000, 3000].map((now) => ({ now, raw })),
    );
    expect(eventTimes(outputs, 'smoking')).toEqual([2000]);
    const event = allEvents(outputs)[0];
    expect(event.startedAt).toBe(0);
    expect(event.triggeredAt).toBe(2000);
    expect(event.severity).toBe(RULE_META.smoking.severity);
    expect(event.message).toBe(RULE_META.smoking.speech);
    expect(event.detail).toContain('靠近口鼻');
    expect(event.detail).toContain('未检测到手机');
    expect(event.meta?.hand).toBe('right');
    expect(event.meta?.phone).toBe(false);
    expect(Number(event.meta?.distanceRatio)).toBeLessThanOrEqual(
      BEHAVIOR_THRESHOLDS.smokeHandDistance,
    );
  });

  it('手放在身侧不触发；检测到手机时不触发', () => {
    const analyzer = new SafetyAnalyzer();
    const config = configFor(['smoking']);
    const handsDown = frame([det('person', STAND_BOX)], [makePose(STAND_BOX, 'standing')]);
    const outputs = runFrames(
      analyzer,
      config,
      [0, 1000, 2000, 3000, 6000].map((now) => ({ now, raw: handsDown })),
    );
    expect(allEvents(outputs)).toHaveLength(0);

    const phoneAnalyzer = new SafetyAnalyzer();
    const phoneRaw = frame(
      [det('person', STAND_BOX), det('cell phone', boxAt(0.45, 0.35, 0.06, 0.08))],
      [makePose(STAND_BOX, 'smoking')],
    );
    const phoneOutputs = runFrames(
      phoneAnalyzer,
      configFor(['smoking']),
      [0, 1000, 2000, 3000].map((now) => ({ now, raw: phoneRaw })),
    );
    expect(allEvents(phoneOutputs)).toHaveLength(0);
    expect(phoneOutputs[2].out.persons[0]?.phone).toBe(true);
  });
});

describe('默认关闭、基础规则与模型档位', () => {
  it('默认配置下行为规则关闭：攀爬姿态不产生行为事件，基础规则仍正常触发', () => {
    const analyzer = new SafetyAnalyzer();
    const config = makeConfig();
    const raw = frame([det('person', STAND_BOX)], [makePose(STAND_BOX, 'climbing')]);
    const outputs = runFrames(
      analyzer,
      config,
      [0, 1000, 2000].map((now) => ({ now, raw })),
    );
    const events = allEvents(outputs);
    expect(events.map((event) => event.type).sort()).toEqual(['helmet', 'vest']);
    for (const event of events) {
      expect(RULE_KEYS.includes(event.type)).toBe(true);
    }
    expect(events.some((event) => ['running', 'sleeping', 'climbing', 'smoking'].includes(event.type))).toBe(false);
  });

  it('档位→规则支持表（v1.2 扩展矩阵）：lite 无姿态规则、behavior 无 PPE 规则', () => {
    expect(supportedRulesForProfile('standard')).toEqual(RULE_KEYS);
    expect(supportedRulesForProfile('lite')).toEqual([
      'helmet',
      'vest',
      'phone',
      'zone',
      'occupancy',
      'vehicle',
      'fire',
      'smoke',
    ]);
    expect(supportedRulesForProfile('behavior')).toEqual([
      'fall',
      'phone',
      'zone',
      'running',
      'sleeping',
      'climbing',
      'smoking',
      'goggles',
      'gloves',
      'mask',
      'occupancy',
      'vehicle',
      'fire',
      'smoke',
    ]);
    expect(isRuleSupportedByProfile('standard', 'climbing')).toBe(true);
    expect(isRuleSupportedByProfile('lite', 'fall')).toBe(false);
    expect(isRuleSupportedByProfile('lite', 'running')).toBe(false);
    expect(isRuleSupportedByProfile('lite', 'goggles')).toBe(false);
    expect(isRuleSupportedByProfile('lite', 'occupancy')).toBe(true);
    expect(isRuleSupportedByProfile('lite', 'fire')).toBe(true);
    expect(isRuleSupportedByProfile('behavior', 'helmet')).toBe(false);
    expect(isRuleSupportedByProfile('behavior', 'vest')).toBe(false);
    expect(isRuleSupportedByProfile('behavior', 'goggles')).toBe(true);
    expect(isRuleSupportedByProfile('behavior', 'vehicle')).toBe(true);
    expect(isRuleSupportedByProfile('behavior', 'smoking')).toBe(true);
  });

  it('behavior 档（无 PPE 模型）：不把“无 PPE 检测”当缺失，helmet/vest 保持 unknown 且不告警', () => {
    const analyzer = new SafetyAnalyzer();
    const config = makeConfig({}, [], 'behavior');
    const raw = frame([det('person', STAND_BOX)], [makePose(STAND_BOX, 'standing')]);
    const outputs = runFrames(
      analyzer,
      config,
      [0, 1000, 2500, 4000].map((now) => ({ now, raw })),
    );
    expect(allEvents(outputs)).toHaveLength(0);
    expect(outputs[3].out.persons[0]?.helmet).toBe('unknown');
    expect(outputs[3].out.persons[0]?.vest).toBe('unknown');
  });

  it('lite 档（无姿态模型）：即使原始结果混入姿态也不使用，姿态规则不触发', () => {
    const analyzer = new SafetyAnalyzer();
    const config = makeConfig(
      {
        fall: { enabled: true },
        running: { enabled: true },
        sleeping: { enabled: true },
        climbing: { enabled: true },
        smoking: { enabled: true },
      },
      [],
      'lite',
    );
    const raw = frame(
      [det('person', STAND_BOX), det('hat', boxAt(0.45, 0.14, 0.05, 0.05), 0.9, 'ppe'), det('vest', boxAt(0.4, 0.35, 0.12, 0.2), 0.9, 'ppe')],
      [makePose(STAND_BOX, 'climbing'), makePose(SIT_BOX, 'sitting')],
    );
    const outputs = runFrames(
      analyzer,
      config,
      [0, 1000, 1200, 2000, 3000].map((now) => ({ now, raw })),
    );
    expect(allEvents(outputs)).toHaveLength(0);
    expect(outputs[outputs.length - 1].out.persons[0]?.posture).toBe('unknown');
    expect(outputs[outputs.length - 1].out.persons[0]?.helmet).toBe('ok');
    expect(outputs[outputs.length - 1].out.persons[0]?.vest).toBe('ok');
  });
});
