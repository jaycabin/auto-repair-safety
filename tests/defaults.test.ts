/**
 * v1.2 共享契约回归：
 * - RuleKey/RULE_META（引擎、作用域、实验性）、默认值与参数夹取；
 * - 旧配置归一化补全新规则/默认参数并保留 schedule；
 * - isRuleSupportedByProfile 支持矩阵与 THRESHOLDS 新阈值键；
 * - 场景事件可省略 trackId、worker 帧请求/重置消息类型。
 */
import { describe, expect, it } from 'vitest';
import {
  APP_VERSION,
  DEFAULT_OCCUPANCY_LIMIT,
  DEFAULT_RULES,
  DEFAULT_VEHICLE_PROXIMITY,
  EXTENDED_RULE_KEYS,
  OCCUPANCY_LIMIT_MAX,
  OCCUPANCY_LIMIT_MIN,
  RULE_KEYS,
  RULE_META,
  SCENE_RULE_KEYS,
  THRESHOLDS,
  VEHICLE_PROXIMITY_MAX,
  VEHICLE_PROXIMITY_MIN,
  cloneRules,
  createDefaultConfig,
  isRuleSupportedByProfile,
  normalizeConfig,
} from '../src/shared/defaults';
import type {
  AppConfig,
  EventRecord,
  ExtendedRuleKey,
  RuleKey,
  RuleSettingsMap,
  VisionWorkerRequest,
  VisionWorkerResetRequest,
} from '../src/shared/types';

const EXPECTED_EXTENDED: ExtendedRuleKey[] = [
  'goggles',
  'gloves',
  'mask',
  'occupancy',
  'vehicle',
  'fire',
  'smoke',
];

const SCENE_EXPECTED: RuleKey[] = ['occupancy', 'fire', 'smoke'];

function rulesOf(config: AppConfig): RuleSettingsMap {
  return config.cameras[0].rules;
}

function normalizeWithRules(rules: Record<string, unknown>): RuleSettingsMap {
  return rulesOf(
    normalizeConfig({
      version: 2,
      activeCameraId: 'cam-contract',
      cameras: [{ id: 'cam-contract', name: '契约测试工位', zones: [], rules }],
    } as unknown as AppConfig),
  );
}

describe('v1.2 共享契约 — 规则与元数据', () => {
  it('RuleKey/RULE_KEYS 新增 7 条扩展规则，元数据完整且均为实验性', () => {
    expect(EXTENDED_RULE_KEYS).toEqual(EXPECTED_EXTENDED);
    expect(RULE_KEYS).toEqual([
      'helmet',
      'vest',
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
    expect(new Set(RULE_KEYS).size).toBe(RULE_KEYS.length);

    for (const key of EXPECTED_EXTENDED) {
      expect(RULE_KEYS).toContain(key);
      const meta = RULE_META[key];
      for (const text of [meta.label, meta.shortLabel, meta.icon, meta.speech, meta.description]) {
        expect(text.trim().length).toBeGreaterThan(0);
      }
      expect(['high', 'medium', 'low']).toContain(meta.severity);
      expect(meta.experimental).toBe(true);
      expect(['heuristic', 'model', 'rule']).toContain(meta.engine);
      expect(['person', 'scene']).toContain(meta.scope);
    }
    // 既有规则也补齐 engine/scope/experimental 契约字段，且不是实验性规则
    for (const key of RULE_KEYS) {
      expect(['heuristic', 'model', 'rule']).toContain(RULE_META[key].engine);
      expect(['person', 'scene']).toContain(RULE_META[key].scope);
      expect(typeof RULE_META[key].experimental).toBe('boolean');
      if (!EXPECTED_EXTENDED.includes(key as ExtendedRuleKey)) {
        expect(RULE_META[key].experimental).toBe(false);
      }
    }
  });

  it('引擎与作用域符合约定：occupancy/fire/smoke 为 scene，vehicle 为 person', () => {
    expect(RULE_META.goggles).toMatchObject({ engine: 'heuristic', scope: 'person', experimental: true });
    expect(RULE_META.gloves).toMatchObject({ engine: 'heuristic', scope: 'person', experimental: true });
    expect(RULE_META.mask).toMatchObject({ engine: 'heuristic', scope: 'person', experimental: true });
    expect(RULE_META.occupancy).toMatchObject({ engine: 'rule', scope: 'scene', experimental: true });
    expect(RULE_META.vehicle).toMatchObject({ engine: 'model', scope: 'person', experimental: true });
    expect(RULE_META.fire).toMatchObject({ engine: 'heuristic', scope: 'scene', experimental: true });
    expect(RULE_META.smoke).toMatchObject({ engine: 'heuristic', scope: 'scene', experimental: true });

    expect(RULE_META.helmet).toMatchObject({ engine: 'model', scope: 'person', experimental: false });
    expect(RULE_META.zone).toMatchObject({ engine: 'rule', scope: 'person', experimental: false });

    expect(SCENE_RULE_KEYS).toEqual(SCENE_EXPECTED);
    expect(RULE_KEYS.filter((key) => RULE_META[key].scope === 'scene')).toEqual(SCENE_EXPECTED);
  });
});

describe('v1.2 共享契约 — 版本、默认值与参数', () => {
  it('APP_VERSION 为 1.2.1，配置 schema version 仍为 2', () => {
    expect(APP_VERSION).toBe('1.2.1');
    expect(createDefaultConfig().version).toBe(2);
  });

  it('新规则默认关闭，确认/冷却时间与默认参数符合约定', () => {
    const expected: Record<string, { confirmSec: number; cooldownSec: number }> = {
      goggles: { confirmSec: 3, cooldownSec: 120 },
      gloves: { confirmSec: 3, cooldownSec: 120 },
      mask: { confirmSec: 3, cooldownSec: 120 },
      occupancy: { confirmSec: 2, cooldownSec: 60 },
      vehicle: { confirmSec: 1, cooldownSec: 45 },
      fire: { confirmSec: 1, cooldownSec: 30 },
      smoke: { confirmSec: 2, cooldownSec: 60 },
    };
    for (const [key, value] of Object.entries(expected)) {
      const rule = DEFAULT_RULES[key as RuleKey];
      expect(rule.enabled).toBe(false);
      expect(rule.confirmSec).toBe(value.confirmSec);
      expect(rule.cooldownSec).toBe(value.cooldownSec);
    }
    expect(DEFAULT_OCCUPANCY_LIMIT).toBe(4);
    expect(DEFAULT_VEHICLE_PROXIMITY).toBe(0.06);
    expect(DEFAULT_RULES.occupancy.params?.limit).toBe(DEFAULT_OCCUPANCY_LIMIT);
    expect(DEFAULT_RULES.vehicle.params?.proximity).toBe(DEFAULT_VEHICLE_PROXIMITY);
    // 既有规则默认值不变
    expect(DEFAULT_RULES.helmet).toMatchObject({ enabled: true, confirmSec: 2, cooldownSec: 60 });
    expect(DEFAULT_RULES.vest).toMatchObject({ enabled: true, confirmSec: 2, cooldownSec: 60 });
    expect(DEFAULT_RULES.zone).toMatchObject({ enabled: true, confirmSec: 0.8, cooldownSec: 60 });
    expect(DEFAULT_RULES.running).toMatchObject({ enabled: false, confirmSec: 1, cooldownSec: 30 });
  });

  it('cloneRules 深拷贝 params，跨摄像头/默认值互不影响', () => {
    const a = cloneRules();
    const b = cloneRules();
    expect(a.occupancy.params).not.toBe(b.occupancy.params);
    expect(a.vehicle.params).not.toBe(b.vehicle.params);
    a.occupancy.params!.limit = 9;
    a.vehicle.params!.proximity = 0.2;
    expect(b.occupancy.params?.limit).toBe(4);
    expect(b.vehicle.params?.proximity).toBe(0.06);
    expect(DEFAULT_RULES.occupancy.params?.limit).toBe(4);
    expect(DEFAULT_RULES.vehicle.params?.proximity).toBe(0.06);
  });
});

describe('v1.2 共享契约 — 旧配置归一化', () => {
  it('旧配置缺新规则时补全默认值、默认参数与 enabled:false，并保留已有 schedule', () => {
    const legacy = {
      version: 1,
      activeCameraId: 'cam-legacy',
      cameras: [
        {
          id: 'cam-legacy',
          name: '旧工位',
          zones: [],
          rules: {
            helmet: { enabled: true, confirmSec: 2, cooldownSec: 60 },
            occupancy: {
              enabled: true,
              confirmSec: 2,
              cooldownSec: 60,
              schedule: [{ days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' }],
            },
          },
        },
      ],
      general: { modelProfile: 'standard' },
    } as unknown as AppConfig;

    const cfg = normalizeConfig(legacy);
    expect(cfg.version).toBe(2);
    const rules = rulesOf(cfg);
    for (const key of RULE_KEYS) expect(rules[key]).toBeDefined();
    expect(rules.helmet.enabled).toBe(true);
    expect(rules.goggles).toMatchObject({ enabled: false, confirmSec: 3, cooldownSec: 120 });
    expect(rules.gloves).toMatchObject({ enabled: false, confirmSec: 3, cooldownSec: 120 });
    expect(rules.mask).toMatchObject({ enabled: false, confirmSec: 3, cooldownSec: 120 });
    expect(rules.fire).toMatchObject({ enabled: false, confirmSec: 1, cooldownSec: 30 });
    expect(rules.smoke).toMatchObject({ enabled: false, confirmSec: 2, cooldownSec: 60 });
    expect(rules.occupancy.enabled).toBe(true);
    expect(rules.occupancy.params?.limit).toBe(4);
    expect(rules.occupancy.schedule).toEqual([
      { days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' },
    ]);
    expect(rules.vehicle.params?.proximity).toBe(0.06);
  });

  it('夹取 occupancy.limit 1..50 与 vehicle.proximity 0.01..0.30；非法值回退默认', () => {
    const build = (limit: unknown, proximity: unknown): RuleSettingsMap =>
      normalizeWithRules({
        occupancy: { enabled: true, confirmSec: 2, cooldownSec: 60, params: { limit } },
        vehicle: { enabled: true, confirmSec: 1, cooldownSec: 45, params: { proximity } },
      });

    expect(build(-5, -1).occupancy.params?.limit).toBe(OCCUPANCY_LIMIT_MIN);
    expect(build(0, 0).occupancy.params?.limit).toBe(OCCUPANCY_LIMIT_MIN);
    expect(build(0, 0).vehicle.params?.proximity).toBe(VEHICLE_PROXIMITY_MIN);
    expect(build(999, 0.9).occupancy.params?.limit).toBe(OCCUPANCY_LIMIT_MAX);
    expect(build(999, 0.9).vehicle.params?.proximity).toBe(VEHICLE_PROXIMITY_MAX);
    expect(build(3.6, 0.123).occupancy.params?.limit).toBe(4);
    expect(build(3.6, 0.123).vehicle.params?.proximity).toBe(0.123);
    expect(build('abc', 'abc').occupancy.params?.limit).toBe(DEFAULT_OCCUPANCY_LIMIT);
    expect(build('abc', 'abc').vehicle.params?.proximity).toBe(DEFAULT_VEHICLE_PROXIMITY);
    expect(build(undefined, undefined).occupancy.params?.limit).toBe(DEFAULT_OCCUPANCY_LIMIT);
    expect(build(undefined, undefined).vehicle.params?.proximity).toBe(DEFAULT_VEHICLE_PROXIMITY);
    expect(build(1, 0.01).occupancy.params?.limit).toBe(OCCUPANCY_LIMIT_MIN);
    expect(build(1, 0.01).vehicle.params?.proximity).toBe(VEHICLE_PROXIMITY_MIN);
    expect(build(50, 0.3).occupancy.params?.limit).toBe(OCCUPANCY_LIMIT_MAX);
    expect(build(50, 0.3).vehicle.params?.proximity).toBe(VEHICLE_PROXIMITY_MAX);
  });

  it('新规则启用/参数/时段可保存；多摄像头 params 互相独立', () => {
    const cfg = createDefaultConfig();
    cfg.cameras[0].rules.vehicle.enabled = true;
    cfg.cameras[0].rules.vehicle.params = { proximity: 0.2 };
    cfg.cameras[0].rules.smoke.enabled = true;
    cfg.cameras[0].rules.smoke.schedule = [{ days: [1], start: '22:00', end: '06:00' }];
    const norm = normalizeConfig(cfg);
    expect(norm.cameras[0].rules.vehicle.params?.proximity).toBe(0.2);
    expect(norm.cameras[0].rules.smoke.schedule).toEqual([
      { days: [1], start: '22:00', end: '06:00' },
    ]);
    expect(norm.version).toBe(2);

    const multi = normalizeConfig({
      version: 2,
      activeCameraId: 'cam-a',
      cameras: [
        { id: 'cam-a', name: 'A 工位', zones: [] },
        { id: 'cam-b', name: 'B 工位', zones: [] },
      ],
    } as unknown as AppConfig);
    expect(multi.cameras).toHaveLength(2);
    multi.cameras[0].rules.occupancy.params!.limit = 7;
    expect(multi.cameras[1].rules.occupancy.params?.limit).toBe(4);
    expect(multi.cameras[0].rules.occupancy.params).not.toBe(multi.cameras[1].rules.occupancy.params);
  });
});

describe('v1.2 共享契约 — 档位矩阵与阈值', () => {
  it('standard 全支持；lite 排除姿态相关规则；behavior 排除 helmet/vest 但支持姿态新规则', () => {
    for (const key of RULE_KEYS) {
      expect(isRuleSupportedByProfile('standard', key)).toBe(true);
    }
    const lite = RULE_KEYS.filter((key) => isRuleSupportedByProfile('lite', key));
    expect(lite).toEqual(['helmet', 'vest', 'phone', 'zone', 'occupancy', 'vehicle', 'fire', 'smoke']);
    const behavior = RULE_KEYS.filter((key) => isRuleSupportedByProfile('behavior', key));
    expect(behavior).toEqual([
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

    for (const key of ['goggles', 'gloves', 'mask'] as ExtendedRuleKey[]) {
      expect(isRuleSupportedByProfile('lite', key)).toBe(false);
      expect(isRuleSupportedByProfile('behavior', key)).toBe(true);
    }
    for (const key of ['occupancy', 'vehicle', 'fire', 'smoke'] as ExtendedRuleKey[]) {
      expect(isRuleSupportedByProfile('lite', key)).toBe(true);
      expect(isRuleSupportedByProfile('behavior', key)).toBe(true);
    }
    expect(isRuleSupportedByProfile('behavior', 'helmet')).toBe(false);
    expect(isRuleSupportedByProfile('behavior', 'vest')).toBe(false);
  });

  it('THRESHOLDS 新增 vehicle/heuristic 键，且随灵敏度升高阈值不升', () => {
    for (const sensitivity of ['low', 'standard', 'high'] as const) {
      const t = THRESHOLDS[sensitivity];
      for (const value of [t.vehicle, t.heuristic]) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThan(0);
        expect(value).toBeLessThan(1);
      }
    }
    expect(THRESHOLDS.low.vehicle).toBeGreaterThanOrEqual(THRESHOLDS.standard.vehicle);
    expect(THRESHOLDS.standard.vehicle).toBeGreaterThanOrEqual(THRESHOLDS.high.vehicle);
    expect(THRESHOLDS.low.heuristic).toBeGreaterThanOrEqual(THRESHOLDS.standard.heuristic);
    expect(THRESHOLDS.standard.heuristic).toBeGreaterThanOrEqual(THRESHOLDS.high.heuristic);
  });
});

describe('v1.2 共享契约 — 场景事件与 worker 协议类型', () => {
  it('场景事件可省略 trackId；worker 帧请求可带启用扩展规则，重置消息可表达', () => {
    const sceneEvent: EventRecord = {
      id: 'evt-scene',
      type: 'fire',
      severity: 'high',
      cameraId: 'cam-1',
      cameraName: '1 号工位',
      startedAt: 1,
      triggeredAt: 2,
      title: '检测到火焰',
      message: '检测到火焰，请立即撤离并处置',
      reviewStatus: 'open',
    };
    expect(sceneEvent.trackId).toBeUndefined();

    const frame: VisionWorkerRequest = {
      id: 1,
      jpeg: new Uint8Array([1, 2, 3]),
      enabledExtendedRules: ['goggles', 'fire', 'smoke'],
    };
    expect(frame.enabledExtendedRules).toEqual(['goggles', 'fire', 'smoke']);

    const reset: VisionWorkerResetRequest = {
      id: 2,
      kind: 'reset',
      enabledExtendedRules: ['fire'],
    };
    expect(reset.kind).toBe('reset');
    expect(reset.enabledExtendedRules).toEqual(['fire']);
  });
});
