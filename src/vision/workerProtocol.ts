/**
 * 视觉 worker 的内部协议扩展（不修改 src/shared/types.ts 的公开契约）：
 * - VisionWorkerRequest 仍是 { id, jpeg }；这里额外允许可选的 modelProfile 字段。
 * - workerData 允许可选的 modelProfile，用于启动时只加载对应档位的模型。
 * - VisionWorkerResponse 保持 shared 原样（不改响应结构）。
 */

import type { ModelProfile, VisionWorkerRequest } from '../shared/types';

/** 主进程 → worker 的请求（共享类型 + 档位扩展字段）。 */
export interface VisionWorkerRequestWithProfile extends VisionWorkerRequest {
  /** 可选检测模型档位；缺省 standard（与 v1.0 行为一致）。 */
  modelProfile?: ModelProfile;
}

/** worker 内部校验后的请求（modelProfile 一定有值）。 */
export interface NormalizedVisionWorkerRequest extends VisionWorkerRequest {
  modelProfile: ModelProfile;
}

/** workerData 形状。 */
export interface VisionWorkerInitData {
  modelDir?: string;
  /** 可选；启动时加载该档位所需的模型，后续请求可按需懒加载其它模型。 */
  modelProfile?: ModelProfile;
}
