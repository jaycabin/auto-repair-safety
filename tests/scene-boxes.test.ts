/**
 * 场景框透传（v1.2）单测：
 * 纯函数 buildSceneBoxes 从 raw.detections 派生 DetectResult.sceneBoxes。
 * 覆盖：规则默认关闭/逐条开关、车辆标签映射、火焰/烟雾启发式映射、灵敏度阈值边界、
 * 模型档位门控（含注入 supportsRule）、原始 score/box 保留与顺序、非法输入与空结果。
 */
import { describe, expect, it } from 'vitest';
import { buildSceneBoxes, VEHICLE_DETECTION_LABELS } from '../src/main/sceneBoxes';
import type { SceneBoxBuildConfig, SceneBoxRuleFlags } from '../src/main/sceneBoxes';
import { createDefaultConfig, isRuleSupportedByProfile, THRESHOLDS } from '../src/shared/defaults';
import type {
  ModelProfile,
  NormalizedBox,
  RawDetection,
  RuleKey,
  SceneBoxDetection,
  Sensitivity,
} from '../src/shared/types';

const BOX: NormalizedBox = { x: 0.125, y: 0.25, w: 0.5, h: 0.375 };
const ALL_ON: SceneBoxRuleFlags = {
  vehicle: { enabled: true },
  fire: { enabled: true },
  smoke: { enabled: true },
};

function detection(
  partial: Partial<RawDetection> & Pick<RawDetection, 'model' | 'label'>,
): RawDetection {
  return { score: 0.9, box: { ...BOX }, ...partial };
}

function run(
  detections: RawDetection[] | null | undefined,
  options: Partial<SceneBoxBuildConfig> = {},
): SceneBoxDetection[] {
  return buildSceneBoxes(detections, {
    rules: ALL_ON,
    sensitivity: 'standard',
    modelProfile: 'standard',
    ...options,
  });
}

const fireOf = (score: number): RawDetection =>
  detection({ model: 'heuristic', label: 'fire', score });
const smokeOf = (score: number): RawDetection =>
  detection({ model: 'heuristic', label: 'smoke', score });
const carOf = (score: number, label = 'car'): RawDetection =>
  detection({ model: 'coco', label, score });

describe('buildSceneBoxes — 规则开关', () => {
  it('默认配置（新规则关闭）不输出任何场景框；空/缺失检测返回 []', () => {
    const defaults = createDefaultConfig();
    const camera = defaults.cameras[0];
    expect(camera.rules.vehicle.enabled).toBe(false);
    expect(camera.rules.fire.enabled).toBe(false);
    expect(camera.rules.smoke.enabled).toBe(false);
    const detections = [carOf(0.99), fireOf(0.99), smokeOf(0.99)];
    expect(
      buildSceneBoxes(detections, {
        rules: camera.rules,
        sensitivity: 'standard',
        modelProfile: 'standard',
      }),
    ).toEqual([]);
    expect(run([])).toEqual([]);
    expect(run(undefined)).toEqual([]);
    expect(run(null)).toEqual([]);
  });

  it('逐条开关：只有启用的规则输出对应类别（车辆/火焰/烟雾相互独立）', () => {
    const detections = [carOf(0.9), fireOf(0.9), smokeOf(0.9)];
    expect(run(detections, { rules: { vehicle: { enabled: true } } })).toEqual([
      { kind: 'vehicle', label: 'car', score: 0.9, box: BOX },
    ]);
    expect(run(detections, { rules: { fire: { enabled: true } } })).toEqual([
      { kind: 'fire', label: 'fire', score: 0.9, box: BOX },
    ]);
    expect(run(detections, { rules: { smoke: { enabled: true } } })).toEqual([
      { kind: 'smoke', label: 'smoke', score: 0.9, box: BOX },
    ]);
    expect(run(detections, { rules: {} })).toEqual([]);
    expect(run(detections, { rules: { vehicle: { enabled: false }, fire: { enabled: false }, smoke: { enabled: false } } })).toEqual([]);
  });

  it('真实 camera.rules 形状：启用 vehicle+fire 时只输出车辆与火焰框，不含关闭的 smoke', () => {
    const config = createDefaultConfig();
    const camera = config.cameras[0];
    camera.rules.vehicle.enabled = true;
    camera.rules.fire.enabled = true;
    const boxes = buildSceneBoxes([carOf(0.9), fireOf(0.9), smokeOf(0.9)], {
      rules: camera.rules,
      sensitivity: 'standard',
      modelProfile: 'standard',
    });
    expect(boxes.map((item) => item.kind)).toEqual(['vehicle', 'fire']);
  });
});

describe('buildSceneBoxes — 标签映射', () => {
  it('车辆：coco 的 car/motorcycle/bus/truck → kind=vehicle 且保留原始 label', () => {
    expect([...VEHICLE_DETECTION_LABELS]).toEqual(['car', 'motorcycle', 'bus', 'truck']);
    const boxes = run(VEHICLE_DETECTION_LABELS.map((label) => carOf(0.8, label)));
    expect(boxes.map((item) => item.kind)).toEqual(['vehicle', 'vehicle', 'vehicle', 'vehicle']);
    expect(boxes.map((item) => item.label)).toEqual(['car', 'motorcycle', 'bus', 'truck']);
    for (const box of boxes) {
      expect(box.score).toBe(0.8);
      expect(box.box).toEqual(BOX);
    }
  });

  it('车辆：非车辆标签、非 coco 模型（bicycle/person/van、heuristic/ppe 的 car）不输出', () => {
    expect(
      run([
        detection({ model: 'coco', label: 'bicycle' }),
        detection({ model: 'coco', label: 'person' }),
        detection({ model: 'coco', label: 'van' }),
        detection({ model: 'heuristic', label: 'car' }),
        detection({ model: 'ppe', label: 'car' }),
      ]),
    ).toEqual([]);
  });

  it('火焰/烟雾：仅 heuristic 的 fire/smoke 映射为 kind=fire/smoke 并保留 label', () => {
    const boxes = run([
      detection({ model: 'heuristic', label: 'fire', score: 0.7, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } }),
      detection({ model: 'heuristic', label: 'smoke', score: 0.6, box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 } }),
    ]);
    expect(boxes).toEqual([
      { kind: 'fire', label: 'fire', score: 0.7, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } },
      { kind: 'smoke', label: 'smoke', score: 0.6, box: { x: 0.2, y: 0.3, w: 0.4, h: 0.5 } },
    ]);
    // 其它启发式标签（PPE 正向/负向证据）不当作场景框
    expect(
      run([
        detection({ model: 'heuristic', label: 'goggles' }),
        detection({ model: 'heuristic', label: 'nogoggles' }),
        detection({ model: 'heuristic', label: 'glove' }),
        detection({ model: 'heuristic', label: 'noglove' }),
        detection({ model: 'heuristic', label: 'mask' }),
        detection({ model: 'heuristic', label: 'nomask' }),
      ]),
    ).toEqual([]);
    // 模型不匹配：coco/ppe 的 fire/smoke 不输出
    expect(
      run([
        detection({ model: 'coco', label: 'fire' }),
        detection({ model: 'ppe', label: 'smoke' }),
      ]),
    ).toEqual([]);
  });
});

describe('buildSceneBoxes — 阈值与档位', () => {
  it('阈值边界：score === 阈值包含，低于阈值排除（车辆用 vehicle 阈值、火焰/烟雾用 heuristic 阈值）', () => {
    const vThreshold = THRESHOLDS.standard.vehicle;
    const hThreshold = THRESHOLDS.standard.heuristic;
    expect(run([carOf(vThreshold)])).toHaveLength(1);
    expect(run([carOf(vThreshold - 0.0001)])).toEqual([]);
    expect(run([fireOf(hThreshold)])).toHaveLength(1);
    expect(run([fireOf(hThreshold - 0.0001)])).toEqual([]);
    expect(run([smokeOf(hThreshold)])).toHaveLength(1);
    expect(run([smokeOf(hThreshold - 0.0001)])).toEqual([]);
  });

  it('灵敏度：vehicle 用 THRESHOLDS[sensitivity].vehicle，heuristic 用 .heuristic', () => {
    // 处于 low 与 standard 之间的车辆分数：low 不通过，standard/high 通过
    const vehicleMid = (THRESHOLDS.low.vehicle + THRESHOLDS.standard.vehicle) / 2;
    expect(run([carOf(vehicleMid)], { sensitivity: 'low' })).toEqual([]);
    expect(run([carOf(vehicleMid)], { sensitivity: 'standard' })).toHaveLength(1);
    expect(run([carOf(vehicleMid)], { sensitivity: 'high' })).toHaveLength(1);
    // 处于 high 与 standard 之间的启发式分数：low/standard 不通过，high 通过
    const heuristicMid = (THRESHOLDS.high.heuristic + THRESHOLDS.standard.heuristic) / 2;
    for (const sensitivity of ['low', 'standard'] as Sensitivity[]) {
      expect(run([fireOf(heuristicMid)], { sensitivity })).toEqual([]);
    }
    expect(run([fireOf(heuristicMid)], { sensitivity: 'high' })).toHaveLength(1);
    // 高于 low 阈值时三种灵敏度都通过
    const allPass = Math.max(THRESHOLDS.low.vehicle, THRESHOLDS.low.heuristic);
    for (const sensitivity of ['low', 'standard', 'high'] as Sensitivity[]) {
      expect(run([carOf(allPass), fireOf(allPass), smokeOf(allPass)], { sensitivity })).toHaveLength(3);
    }
  });

  it('档位门控：supportsRule 返回 false 时不输出（三条规则各自独立）；当前矩阵三档均支持', () => {
    const detections = [carOf(0.9), fireOf(0.9), smokeOf(0.9)];
    for (const blocked of ['vehicle', 'fire', 'smoke'] as const) {
      const supportsRule = (profile: ModelProfile, key: RuleKey): boolean =>
        key !== blocked && isRuleSupportedByProfile(profile, key);
      const boxes = run(detections, { supportsRule });
      expect(boxes).toHaveLength(2);
      expect(boxes.some((item) => item.kind === blocked)).toBe(false);
    }
    expect(run(detections, { supportsRule: () => false })).toEqual([]);
    // 注入的判断函数收到当前 modelProfile 与规则键
    const seen: string[] = [];
    run(detections, {
      modelProfile: 'lite',
      supportsRule: (profile, key) => {
        seen.push(`${profile}:${key}`);
        return true;
      },
    });
    expect(seen).toEqual(['lite:vehicle', 'lite:fire', 'lite:smoke']);
    // 当前 v1.2 支持矩阵：standard/lite/behavior 都支持 vehicle/fire/smoke
    for (const modelProfile of ['standard', 'lite', 'behavior'] as ModelProfile[]) {
      expect(run(detections, { modelProfile })).toHaveLength(3);
    }
  });
});

describe('buildSceneBoxes — 保留原始数据与健壮性', () => {
  it('保留原始 score/box、保持输入顺序、返回独立 box 副本且不修改原始检测', () => {
    const rawBox = { x: 0.11, y: 0.22, w: 0.33, h: 0.44 };
    const detections: RawDetection[] = [
      detection({ model: 'coco', label: 'truck', score: 0.91, box: rawBox }),
      detection({ model: 'heuristic', label: 'fire', score: 0.73, box: { x: 0.5, y: 0.6, w: 0.2, h: 0.1 } }),
      detection({ model: 'heuristic', label: 'smoke', score: 0.66, box: { x: 0.3, y: 0.2, w: 0.4, h: 0.3 } }),
      detection({ model: 'coco', label: 'car', score: 0.61, box: { x: 0.05, y: 0.07, w: 0.15, h: 0.2 } }),
    ];
    const boxes = run(detections);
    expect(boxes).toEqual([
      { kind: 'vehicle', label: 'truck', score: 0.91, box: { x: 0.11, y: 0.22, w: 0.33, h: 0.44 } },
      { kind: 'fire', label: 'fire', score: 0.73, box: { x: 0.5, y: 0.6, w: 0.2, h: 0.1 } },
      { kind: 'smoke', label: 'smoke', score: 0.66, box: { x: 0.3, y: 0.2, w: 0.4, h: 0.3 } },
      { kind: 'vehicle', label: 'car', score: 0.61, box: { x: 0.05, y: 0.07, w: 0.15, h: 0.2 } },
    ]);
    // 不取整/不改写 score
    expect(run([carOf(0.8123, 'bus')])[0].score).toBe(0.8123);
    // box 是副本：改结果不影响原始检测
    expect(boxes[0].box).not.toBe(rawBox);
    boxes[0].box.x = 0.99;
    expect(detections[0].box.x).toBe(0.11);
    expect(rawBox.x).toBe(0.11);
  });

  it('非法/缺失字段的检测被忽略，不会抛出或产生脏框', () => {
    const malformed = [
      { model: 'coco', label: 'car', score: Number.NaN, box: BOX },
      { model: 'heuristic', label: 'fire', score: 0.9, box: null },
      { model: 'heuristic', label: 'smoke', score: Number.POSITIVE_INFINITY, box: BOX },
      { model: 'coco', label: '', score: 0.9, box: BOX },
      { model: 'coco', label: 'car', score: '0.99', box: BOX },
      null,
      undefined,
    ] as unknown as RawDetection[];
    expect(run(malformed)).toEqual([]);
    // 合法项仍正常输出
    expect(run([...malformed, carOf(0.9)])).toHaveLength(1);
  });
});
