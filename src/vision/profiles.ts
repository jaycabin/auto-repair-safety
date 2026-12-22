/**
 * 模型档位 ↔ 模型集合的纯映射（不依赖 onnxruntime）。
 *
 * - standard：人员 + PPE + 姿态（全部三个模型，默认档位，行为与 v1.0 一致）
 * - lite：人员 + PPE（coco + ppe；不加载/不运行 pose）
 * - behavior：人员 + 姿态（coco + pose；不加载/不运行 ppe）
 *
 * 供 VisionEngine、vision worker、VisionClient 与行为分析器共用，避免多处硬编码。
 */

import type { ModelProfile } from '../shared/types';

export type VisionModelName = 'coco' | 'ppe' | 'pose';

export const MODEL_PROFILE_NAMES: readonly ModelProfile[] = ['standard', 'lite', 'behavior'];

export const MODEL_PROFILE_MODELS: Record<ModelProfile, readonly VisionModelName[]> = {
  standard: ['coco', 'ppe', 'pose'],
  lite: ['coco', 'ppe'],
  behavior: ['coco', 'pose'],
};

export function isModelProfile(value: unknown): value is ModelProfile {
  return value === 'standard' || value === 'lite' || value === 'behavior';
}

/** 非法/缺省值回退到 fallback（默认 standard），永不抛错。 */
export function normalizeModelProfile(
  value: unknown,
  fallback: ModelProfile = 'standard',
): ModelProfile {
  return isModelProfile(value) ? value : fallback;
}

/** 当前档位是否包含某个模型。未知档位按 standard 处理。 */
export function profileSupportsModel(profile: ModelProfile, model: VisionModelName): boolean {
  const models = MODEL_PROFILE_MODELS[profile] ?? MODEL_PROFILE_MODELS.standard;
  return models.includes(model);
}
