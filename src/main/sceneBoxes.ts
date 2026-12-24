/**
 * 安修卫士 — 场景框（车辆 / 火焰 / 烟雾）派生（v1.2）
 *
 * 视觉 worker 的 raw.detections 已包含：
 * - COCO 车辆检测：model='coco'，label ∈ car/motorcycle/bus/truck；
 * - 启发式场景证据：model='heuristic'，label ∈ fire/smoke（场景级候选框）。
 *
 * 本模块用纯函数把这些原始检测按“当前工位规则 + 灵敏度阈值 + 模型档位”过滤成
 * DetectResult.sceneBoxes，供渲染层实时叠加与标注视频逐帧绘制。
 * 规则默认关闭，因此默认不会产生任何场景框；不修改原始 score/box。
 */

import type {
  ModelProfile,
  NormalizedBox,
  RawDetection,
  RuleKey,
  SceneBoxDetection,
  SceneBoxKind,
  Sensitivity,
} from '../shared/types';
import { isRuleSupportedByProfile, THRESHOLDS } from '../shared/defaults';

/** COCO 中映射为“车辆”的标签（bicycle 不参与车辆接近规则）。 */
export const VEHICLE_DETECTION_LABELS = ['car', 'motorcycle', 'bus', 'truck'] as const;
const VEHICLE_LABEL_SET = new Set<string>(VEHICLE_DETECTION_LABELS);

/** 只关心三条场景框规则是否启用；完整 RuleSettings / RuleSettingsMap 可直接传入。 */
export interface SceneBoxRuleFlags {
  vehicle?: { enabled?: boolean } | null;
  fire?: { enabled?: boolean } | null;
  smoke?: { enabled?: boolean } | null;
}

export interface SceneBoxBuildConfig {
  /** 当前工位规则（camera.rules 可直接传入）。 */
  rules: SceneBoxRuleFlags;
  /** 当前灵敏度，决定 vehicle/heuristic 置信度阈值。 */
  sensitivity: Sensitivity;
  /** 当前检测模型档位；档位不支持对应规则时不输出框。 */
  modelProfile: ModelProfile;
  /**
   * 可注入的档位规则支持判断（缺省 isRuleSupportedByProfile）。
   * 当前 v1.2 矩阵中 lite/behavior 都支持 vehicle/fire/smoke；保留该依赖便于测试与后续档位调整。
   */
  supportsRule?: (profile: ModelProfile, key: RuleKey) => boolean;
}

function copyBox(box: NormalizedBox): NormalizedBox {
  return { x: box.x, y: box.y, w: box.w, h: box.h };
}

/**
 * 从 raw.detections 生成场景框列表（保持原始检测顺序）：
 * - vehicle：model='coco'、label ∈ car/motorcycle/bus/truck；vehicle 规则启用、档位支持，
 *   且 score >= THRESHOLDS[sensitivity].vehicle；
 * - fire/smoke：model='heuristic'、label=fire|smoke；对应规则启用、档位支持，
 *   且 score >= THRESHOLDS[sensitivity].heuristic；
 * - label 保留原始检测标签（车辆类型/火焰/烟雾），score 与 box 原样保留；
 * - 没有匹配时返回空数组。
 */
export function buildSceneBoxes(
  detections: readonly RawDetection[] | null | undefined,
  config: SceneBoxBuildConfig,
): SceneBoxDetection[] {
  const result: SceneBoxDetection[] = [];
  if (!Array.isArray(detections) || detections.length === 0) return result;
  const rules = config.rules ?? {};
  const thresholds = THRESHOLDS[config.sensitivity] ?? THRESHOLDS.standard;
  const supportsRule = config.supportsRule ?? isRuleSupportedByProfile;
  const isEnabled = (key: SceneBoxKind): boolean => rules[key]?.enabled === true;
  const isSupported = (key: SceneBoxKind): boolean => supportsRule(config.modelProfile, key);

  for (const detection of detections) {
    if (!detection || typeof detection !== 'object') continue;
    const label = typeof detection.label === 'string' ? detection.label : '';
    if (!label) continue;
    if (typeof detection.score !== 'number' || !Number.isFinite(detection.score)) continue;
    if (!detection.box || typeof detection.box !== 'object') continue;

    if (detection.model === 'coco' && VEHICLE_LABEL_SET.has(label)) {
      if (!isEnabled('vehicle') || !isSupported('vehicle')) continue;
      if (detection.score < thresholds.vehicle) continue;
      result.push({
        kind: 'vehicle',
        label,
        score: detection.score,
        box: copyBox(detection.box),
      });
      continue;
    }

    if (detection.model === 'heuristic' && (label === 'fire' || label === 'smoke')) {
      const kind: SceneBoxKind = label;
      if (!isEnabled(kind) || !isSupported(kind)) continue;
      if (detection.score < thresholds.heuristic) continue;
      result.push({
        kind,
        label,
        score: detection.score,
        box: copyBox(detection.box),
      });
    }
  }

  return result;
}
