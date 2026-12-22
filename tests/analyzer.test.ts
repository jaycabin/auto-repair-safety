import { describe, expect, it } from 'vitest';
import { SafetyAnalyzer, classifyPosture, pointInPolygon } from '../src/main/analyzer';
import type {
  Keypoint,
  NormalizedBox,
  RawDetection,
  RawPose,
  RuleKey,
  RuleSettings,
  RuleSettingsMap,
  VisionFrameResult,
  Zone,
} from '../src/shared/types';
import { cloneRules, RULE_KEYS } from '../src/shared/defaults';

const CAMERA = { cameraId: 'cam-test', cameraName: '测试工位' };

function box(x: number, y: number, w: number, h: number): NormalizedBox {
  return { x, y, w, h };
}

function personBox(): NormalizedBox {
  return box(0.35, 0.15, 0.22, 0.72);
}

function det(label: string, b: NormalizedBox, score = 0.9, model: RawDetection['model'] = 'coco'): RawDetection {
  return { model, label, score, box: b };
}

function makePose(poseBox: NormalizedBox, mode: 'standing' | 'lying', headScore = 0.9, torsoScore = 0.9): RawPose {
  const kps: Keypoint[] = Array.from({ length: 17 }, () => ({ x: poseBox.x + poseBox.w / 2, y: poseBox.y + poseBox.h / 2, score: 0 }));
  const set = (index: number, rx: number, ry: number, score: number): void => {
    kps[index] = { x: poseBox.x + rx * poseBox.w, y: poseBox.y + ry * poseBox.h, score };
  };
  if (mode === 'lying') {
    set(0, 0.08, 0.45, headScore);
    set(1, 0.1, 0.42, headScore);
    set(2, 0.1, 0.48, headScore);
    set(3, 0.06, 0.4, headScore);
    set(4, 0.06, 0.5, headScore);
    set(5, 0.28, 0.42, torsoScore);
    set(6, 0.28, 0.58, torsoScore);
    set(7, 0.4, 0.35, torsoScore);
    set(8, 0.4, 0.65, torsoScore);
    set(9, 0.55, 0.3, torsoScore);
    set(10, 0.55, 0.7, torsoScore);
    set(11, 0.62, 0.45, torsoScore);
    set(12, 0.62, 0.55, torsoScore);
    set(13, 0.78, 0.42, torsoScore);
    set(14, 0.78, 0.58, torsoScore);
    set(15, 0.94, 0.42, torsoScore);
    set(16, 0.94, 0.58, torsoScore);
  } else {
    set(0, 0.5, 0.1, headScore);
    set(1, 0.47, 0.08, headScore);
    set(2, 0.53, 0.08, headScore);
    set(3, 0.44, 0.09, headScore);
    set(4, 0.56, 0.09, headScore);
    set(5, 0.4, 0.25, torsoScore);
    set(6, 0.6, 0.25, torsoScore);
    set(7, 0.35, 0.4, torsoScore);
    set(8, 0.65, 0.4, torsoScore);
    set(9, 0.36, 0.52, torsoScore);
    set(10, 0.64, 0.52, torsoScore);
    set(11, 0.42, 0.55, torsoScore);
    set(12, 0.58, 0.55, torsoScore);
    set(13, 0.44, 0.75, torsoScore);
    set(14, 0.56, 0.75, torsoScore);
    set(15, 0.45, 0.95, torsoScore);
    set(16, 0.55, 0.95, torsoScore);
  }
  return { score: 0.9, box: poseBox, keypoints: kps };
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
): { cameraId: string; cameraName: string; zones: Zone[]; rules: RuleSettingsMap; sensitivity: 'standard' } {
  const rules = cloneRules();
  for (const key of RULE_KEYS) {
    const o = overrides[key];
    if (o) rules[key] = { ...rules[key], ...o };
  }
  return { ...CAMERA, zones, rules, sensitivity: 'standard' };
}

function disableAllExcept(except: RuleKey[]): Partial<Record<RuleKey, Partial<RuleSettings>>> {
  const out: Partial<Record<RuleKey, Partial<RuleSettings>>> = {};
  for (const key of RULE_KEYS) if (!except.includes(key)) out[key] = { enabled: false };
  return out;
}

const STANDING_BOX = personBox();

function standingInput(): VisionFrameResult {
  return frame([det('person', STANDING_BOX)], [makePose(STANDING_BOX, 'standing')]);
}

const LYING_BOX = box(0.2, 0.5, 0.55, 0.22);

function lyingInput(): VisionFrameResult {
  return frame([det('person', LYING_BOX)], [makePose(LYING_BOX, 'lying')]);
}

describe('几何与姿态辅助', () => {
  it('pointInPolygon 支持归一化多边形', () => {
    const poly = [
      { x: 0.2, y: 0.2 },
      { x: 0.8, y: 0.2 },
      { x: 0.8, y: 0.8 },
      { x: 0.2, y: 0.8 },
    ];
    expect(pointInPolygon({ x: 0.5, y: 0.5 }, poly)).toBe(true);
    expect(pointInPolygon({ x: 0.1, y: 0.5 }, poly)).toBe(false);
    expect(pointInPolygon({ x: 0.5, y: 0.5 }, [])).toBe(false);
  });

  it('classifyPosture 区分站立与躺地，无姿态时返回 unknown', () => {
    expect(classifyPosture(makePose(STANDING_BOX, 'standing'), STANDING_BOX, 0)).toBe('standing');
    expect(classifyPosture(makePose(LYING_BOX, 'lying'), LYING_BOX, 0)).toBe('lying');
    expect(classifyPosture(undefined, STANDING_BOX, 0)).toBe('unknown');
    expect(classifyPosture(makePose(STANDING_BOX, 'standing'), STANDING_BOX, 0.8)).toBe('walking');
  });
});

describe('PPE 与可见性规则', () => {
  it('有 hat + vest 证据时判定合规，不产生事件', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig();
    const input = standingInput();
    input.detections.push(det('hat', box(0.42, 0.16, 0.1, 0.1), 0.9, 'ppe'));
    input.detections.push(det('vest', box(0.38, 0.3, 0.18, 0.3), 0.9, 'ppe'));
    let events = 0;
    for (const now of [0, 1000, 2000, 4000]) {
      events += analyzer.analyze({ raw: input, now, config: cfg }).events.length;
    }
    expect(events).toBe(0);
    const out = analyzer.analyze({ raw: input, now: 5000, config: cfg });
    expect(out.persons[0].helmet).toBe('ok');
    expect(out.persons[0].vest).toBe('ok');
  });

  it('头部和躯干可见但无 PPE 证据，确认 2 秒后生成安全帽与背心事件', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig();
    expect(analyzer.analyze({ raw: standingInput(), now: 0, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 1000, config: cfg }).events).toHaveLength(0);
    const out = analyzer.analyze({ raw: standingInput(), now: 2000, config: cfg });
    expect(out.persons[0].helmet).toBe('missing');
    expect(out.persons[0].vest).toBe('missing');
    expect(out.events.map((e) => e.type).sort()).toEqual(['helmet', 'vest']);
    for (const e of out.events) {
      expect(e.reviewStatus).toBe('open');
      expect(e.cameraName).toBe('测试工位');
      expect(e.trackId).toBe(1);
      expect(e.startedAt).toBe(0);
      expect(e.triggeredAt).toBe(2000);
    }
  });

  it('nohat / novest 显式证据优先判定为缺失', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig();
    const input = standingInput();
    input.detections.push(det('nohat', box(0.42, 0.16, 0.1, 0.1), 0.92, 'ppe'));
    input.detections.push(det('hat', box(0.42, 0.16, 0.1, 0.1), 0.4, 'ppe'));
    input.detections.push(det('novest', box(0.38, 0.3, 0.18, 0.3), 0.8, 'ppe'));
    const out = analyzer.analyze({ raw: input, now: 0, config: cfg });
    expect(out.persons[0].helmet).toBe('missing');
    expect(out.persons[0].vest).toBe('missing');
  });

  it('头部被遮挡（关键点评分低）时显示无法判定，不触发安全帽告警', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig(disableAllExcept(['helmet']));
    const input = frame([det('person', STANDING_BOX)], [makePose(STANDING_BOX, 'standing', 0.1)]);
    let total = 0;
    for (const now of [0, 1000, 2000, 4000, 8000]) {
      total += analyzer.analyze({ raw: input, now, config: cfg }).events.length;
    }
    expect(total).toBe(0);
    const final = analyzer.analyze({ raw: input, now: 9000, config: cfg });
    expect(final.persons[0].helmet).toBe('unknown');
  });

  it('人物过小（高度 < 画面 10%）时所有 PPE 状态为无法判定', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig(disableAllExcept(['helmet', 'vest']));
    const smallBox = box(0.4, 0.4, 0.06, 0.08);
    const input = frame([det('person', smallBox)], [makePose(smallBox, 'standing')]);
    for (const now of [0, 3000, 6000]) {
      const out = analyzer.analyze({ raw: input, now, config: cfg });
      expect(out.persons[0].helmet).toBe('unknown');
      expect(out.persons[0].vest).toBe('unknown');
      expect(out.events).toHaveLength(0);
    }
  });

  it('没有姿态结果但人物完整入画时，缺失 PPE 仍可告警', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig(disableAllExcept(['helmet']));
    const input = frame([det('person', STANDING_BOX)]);
    expect(analyzer.analyze({ raw: input, now: 0, config: cfg }).events).toHaveLength(0);
    const out = analyzer.analyze({ raw: input, now: 2000, config: cfg });
    expect(out.persons[0].helmet).toBe('missing');
    expect(out.events.map((e) => e.type)).toEqual(['helmet']);
  });
});

describe('跌倒、手机、区域与车下作业区', () => {
  it('躺地姿态持续 1.2 秒后生成疑似跌倒事件', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig(disableAllExcept(['fall']));
    expect(analyzer.analyze({ raw: lyingInput(), now: 0, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: lyingInput(), now: 1000, config: cfg }).events).toHaveLength(0);
    const out = analyzer.analyze({ raw: lyingInput(), now: 1200, config: cfg });
    expect(out.persons[0].posture).toBe('lying');
    expect(out.events.map((e) => e.type)).toEqual(['fall']);
    expect(out.events[0].severity).toBe('high');
  });

  it('车下作业区内的躺姿不触发跌倒告警', () => {
    const analyzer = new SafetyAnalyzer();
    const undercar: Zone = {
      id: 'z-under',
      name: '举升机下方',
      kind: 'undercar',
      enabled: true,
      points: [
        { x: 0.1, y: 0.45 },
        { x: 0.94, y: 0.45 },
        { x: 0.94, y: 0.85 },
        { x: 0.1, y: 0.85 },
      ],
    };
    const cfg = makeConfig(disableAllExcept(['fall']), [undercar]);
    let total = 0;
    for (const now of [0, 1000, 1500, 2500, 5000]) {
      total += analyzer.analyze({ raw: lyingInput(), now, config: cfg }).events.length;
    }
    expect(total).toBe(0);
    const out = analyzer.analyze({ raw: lyingInput(), now: 6000, config: cfg });
    expect(out.persons[0].underCar).toBe(true);
    expect(out.persons[0].posture).toBe('lying');
    expect(out.events).toHaveLength(0);
  });

  it('手机框落入人员范围时 count 为 phone，持续后生成手机事件', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig(disableAllExcept(['phone']));
    const input = frame(
      [det('person', STANDING_BOX), det('cell phone', box(0.4, 0.45, 0.06, 0.08), 0.8)],
      [makePose(STANDING_BOX, 'standing')],
    );
    expect(analyzer.analyze({ raw: input, now: 0, config: cfg }).events).toHaveLength(0);
    const out = analyzer.analyze({ raw: input, now: 2000, config: cfg });
    expect(out.persons[0].phone).toBe(true);
    expect(out.events.map((e) => e.type)).toEqual(['phone']);
  });

  it('脚点进入禁区并持续 0.8 秒后生成禁区事件，包含区域名', () => {
    const analyzer = new SafetyAnalyzer();
    const zone: Zone = {
      id: 'z-restricted',
      name: '检测线入口',
      kind: 'restricted',
      enabled: true,
      points: [
        { x: 0.2, y: 0.7 },
        { x: 0.7, y: 0.7 },
        { x: 0.7, y: 1.0 },
        { x: 0.2, y: 1.0 },
      ],
    };
    const cfg = makeConfig(disableAllExcept(['zone']), [zone]);
    expect(analyzer.analyze({ raw: standingInput(), now: 0, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 500, config: cfg }).events).toHaveLength(0);
    const out = analyzer.analyze({ raw: standingInput(), now: 800, config: cfg });
    expect(out.persons[0].restricted).toBe(true);
    expect(out.persons[0].inZones).toContain('检测线入口');
    expect(out.events.map((e) => e.type)).toEqual(['zone']);
    expect(out.events[0].message).toContain('检测线入口');
    expect(out.events[0].meta?.zoneName).toBe('检测线入口');
  });

  it('冷却期内同一规则不重复生成事件，冷却结束且仍违规时再次提醒', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig({ helmet: { enabled: true, confirmSec: 2, cooldownSec: 3 }, ...disableAllExcept(['helmet']) });
    expect(analyzer.analyze({ raw: standingInput(), now: 0, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 2000, config: cfg }).events).toHaveLength(1);
    expect(analyzer.analyze({ raw: standingInput(), now: 2500, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 3500, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 4999, config: cfg }).events).toHaveLength(0);
    const out = analyzer.analyze({ raw: standingInput(), now: 5000, config: cfg });
    expect(out.events).toHaveLength(1);
    expect(out.events[0].type).toBe('helmet');
  });

  it('同一轨迹保持 trackId；条件消失后计时重置', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig(disableAllExcept(['helmet']));
    const out1 = analyzer.analyze({ raw: standingInput(), now: 0, config: cfg });
    expect(out1.persons[0].trackId).toBe(1);
    const out2 = analyzer.analyze({ raw: standingInput(), now: 1000, config: cfg });
    expect(out2.persons[0].trackId).toBe(1);

    const compliant = standingInput();
    compliant.detections.push(det('hat', box(0.42, 0.16, 0.1, 0.1), 0.9, 'ppe'));
    analyzer.analyze({ raw: compliant, now: 1500, config: cfg });
    // 合规画面打断了连续计时，此后需要重新累计 2 秒
    expect(analyzer.analyze({ raw: standingInput(), now: 2000, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 3500, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 4000, config: cfg }).events).toHaveLength(1);
  });
});

describe('连续观测与低置信姿态（复查修复）', () => {
  it('未检出帧会打断确认计时，不会在重新出现时立即告警', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig(disableAllExcept(['helmet']));
    expect(analyzer.analyze({ raw: standingInput(), now: 0, config: cfg }).events).toHaveLength(0);
    for (const now of [500, 1000, 1500, 2000]) {
      const empty = analyzer.analyze({ raw: frame([]), now, config: cfg });
      expect(empty.persons).toHaveLength(0);
    }
    const reappear = analyzer.analyze({ raw: standingInput(), now: 2100, config: cfg });
    expect(reappear.persons[0].trackId).toBe(1);
    expect(reappear.events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 4099, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 4100, config: cfg }).events).toHaveLength(1);
  });

  it('长时间无帧后重新匹配同一轨迹，不会沿用旧确认计时', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig(disableAllExcept(['helmet']));
    expect(analyzer.analyze({ raw: standingInput(), now: 0, config: cfg }).events).toHaveLength(0);
    // 1900ms 间隔（<2s 容忍）：确认计时继续，但 2s 尚未满足
    expect(analyzer.analyze({ raw: standingInput(), now: 1900, config: cfg }).events).toHaveLength(0);
    // 再间隔 2400ms：超过观测间隙上限，旧计时失效
    const out = analyzer.analyze({ raw: standingInput(), now: 4300, config: cfg });
    expect(out.events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 6299, config: cfg }).events).toHaveLength(0);
    expect(analyzer.analyze({ raw: standingInput(), now: 6300, config: cfg }).events).toHaveLength(1);
  });

  it('姿态置信度低于阈值时不走无姿态兜底，缺 PPE 不触发告警', () => {
    const analyzer = new SafetyAnalyzer();
    const cfg = makeConfig(disableAllExcept(['helmet', 'vest']));
    const lowPose = { ...makePose(STANDING_BOX, 'standing'), score: 0.1 };
    const input = frame([det('person', STANDING_BOX)], [lowPose]);
    for (const now of [0, 2500, 4000, 8000]) {
      const out = analyzer.analyze({ raw: input, now, config: cfg });
      expect(out.persons[0].helmet).toBe('unknown');
      expect(out.persons[0].vest).toBe('unknown');
      expect(out.events).toHaveLength(0);
    }
  });
});
