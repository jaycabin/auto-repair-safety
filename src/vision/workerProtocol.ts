/**
 * 视觉 worker 的内部协议扩展：
 * - shared 的 VisionWorkerRequest 已包含可选的 enabledExtendedRules（启用扩展规则列表）；
 *   这里额外允许可选的 modelProfile 字段，并定义帧请求与重置消息的组合。
 * - 重置时序启发式状态使用 shared 的 VisionWorkerResetRequest（kind: 'reset'）；
 *   帧请求仍为 VisionWorkerRequest（{ id, jpeg, enabledExtendedRules? }）。
 * - workerData 允许可选的 modelProfile，用于启动时只加载对应档位的模型。
 * - VisionWorkerResponse 保持 shared 原样（不改响应结构）。
 * - 归一化后的类型供 worker 内部使用：modelProfile 与扩展规则列表一定有值。
 */

import type {
  ExtendedRuleKey,
  ModelProfile,
  VisionWorkerRequest,
  VisionWorkerResetRequest,
} from '../shared/types';

/** 主进程 → worker 的帧请求（共享类型 + 档位扩展字段）。 */
export interface VisionWorkerRequestWithProfile extends VisionWorkerRequest {
  /** 可选检测模型档位；缺省 standard（与 v1.0 行为一致）。 */
  modelProfile?: ModelProfile;
}

/** worker 内部校验后的帧请求（modelProfile / 启用扩展规则列表一定有值）。 */
export interface NormalizedVisionWorkerRequest extends VisionWorkerRequest {
  modelProfile: ModelProfile;
  /** 缺省归一化为空数组（不运行启发式扩展检测）。 */
  enabledExtendedRules: ExtendedRuleKey[];
}

/** worker 内部校验后的重置消息（列表缺省为空数组，表示重置全部时序状态）。 */
export interface NormalizedVisionWorkerResetRequest extends VisionWorkerResetRequest {
  enabledExtendedRules: ExtendedRuleKey[];
}

/** 主进程 → worker 的消息：帧请求（可带档位）或重置时序启发式状态。 */
export type VisionWorkerMessage = VisionWorkerRequestWithProfile | VisionWorkerResetRequest;

/** worker 内部归一化后的消息。 */
export type NormalizedVisionWorkerMessage =
  | NormalizedVisionWorkerRequest
  | NormalizedVisionWorkerResetRequest;

/** workerData 形状。 */
export interface VisionWorkerInitData {
  modelDir?: string;
  /** 可选；启动时加载该档位所需的模型，后续请求可按需懒加载其它模型。 */
  modelProfile?: ModelProfile;
}
