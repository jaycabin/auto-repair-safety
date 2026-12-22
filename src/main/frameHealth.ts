/**
 * 安修卫士 — 画面健康检测（#4）
 *
 * 对每一帧送入检测的 JPEG 做黑屏 / 遮挡 / 冻结判断，按 camera 维护平滑与恢复状态：
 * - 黑屏（black）：平均亮度 luma < blackLuma（默认 18）；
 * - 遮挡（covered）：非黑屏但细节量 detail < coveredDetail（默认 2.2，低纹理/近物遮挡）；
 * - 冻结（frozen）：仅 source=webcam 或 rtsp 时启用；连续帧间变化 motion < frozenMotion
 *   持续 frozenConfirmMs（默认 5s）。source='file' 或未传 source 时永不判冻结，
 *   避免静态本地视频误报；
 * - 平滑：异常需持续 abnormalConfirmMs（默认 1s）才从 ok 进入；恢复需正常画面持续
 *   recoveryConfirmMs（默认 1.5s）才回到 ok；冻结另需 frozenConfirmMs；
 * - 单帧解码失败：不改状态，只在 detail 中回传“画面读取失败”；
 * - camera 切换 source 时自动清空该 camera 的追踪状态；reset() 供停止/切源显式调用。
 *
 * 阈值均为经验值（公开模型/通用摄像头，无现场数据），只描述画面质量，不参与违规判定。
 * 已知局限：镜头被纹理丰富的近物遮挡时 detail 可能不低而漏判；极低纹理的空白墙面
 * 可能被判为 covered；真实静止场景与冻结在无传感器噪声时难以区分（故冻结需 5s 且
 * 仅实时源启用）。
 */

import type { FrameHealth, FrameHealthState, SourceType } from '../shared/types';
import { decodeJpeg } from '../vision/yolo';

export const FRAME_HEALTH_DEFAULTS = {
  /** 平均亮度低于该值（0..255）判黑屏。 */
  blackLuma: 18,
  /** 细节量低于该值（且非黑屏）判遮挡。 */
  coveredDetail: 2.2,
  /** 帧间平均亮度差低于该值视为无变化。 */
  frozenMotion: 0.4,
  /** 黑屏/遮挡需连续持续多久才上报（毫秒）。 */
  abnormalConfirmMs: 1000,
  /** 冻结需无变化持续多久才上报（毫秒）。 */
  frozenConfirmMs: 5000,
  /** 异常恢复到正常需持续多久（毫秒）。 */
  recoveryConfirmMs: 1500,
} as const;

export interface FrameHealthOptions {
  blackLuma?: number;
  coveredDetail?: number;
  frozenMotion?: number;
  abnormalConfirmMs?: number;
  frozenConfirmMs?: number;
  recoveryConfirmMs?: number;
}

export interface FrameHealthCheckInput {
  /** 摄像头/工位 ID；缺省使用单一默认通道。 */
  cameraId?: string;
  jpeg: Uint8Array;
  /** 当前视频源；只有 webcam/rtsp 参与冻结判断（file/未传不判冻结）。 */
  source?: SourceType;
  /** 帧时间（毫秒时间戳）；缺省 Date.now()。 */
  now?: number;
}

interface ResolvedOptions {
  blackLuma: number;
  coveredDetail: number;
  frozenMotion: number;
  abnormalConfirmMs: number;
  frozenConfirmMs: number;
  recoveryConfirmMs: number;
}

interface SampledFrame {
  width: number;
  height: number;
  stepX: number;
  stepY: number;
  cols: number;
  rows: number;
  luma: number;
  detail: number;
  values: Float32Array;
}

interface CameraHealthState {
  source?: SourceType;
  state: FrameHealthState;
  stateSince?: number;
  blackSince?: number;
  coveredSince?: number;
  lowMotionSince?: number;
  okSince?: number;
  prev?: SampledFrame;
  prevAt?: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 将解码后的 RGBA 图像降采样为亮度网格，并计算平均亮度/细节量（相邻采样点亮度差均值）。 */
function sampleImage(image: { width: number; height: number; data: Uint8Array }): SampledFrame {
  const { width, height, data } = image;
  const stepX = Math.max(1, Math.floor(width / 256));
  const stepY = Math.max(1, Math.floor(height / 256));
  const cols = Math.ceil(width / stepX);
  const rows = Math.ceil(height / stepY);
  const values = new Float32Array(cols * rows);

  let lumaSum = 0;
  for (let gy = 0; gy < rows; gy++) {
    const y = Math.min(height - 1, gy * stepY);
    for (let gx = 0; gx < cols; gx++) {
      const x = Math.min(width - 1, gx * stepX);
      const offset = (y * width + x) * 4;
      const luma = 0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2];
      values[gy * cols + gx] = luma;
      lumaSum += luma;
    }
  }

  let detailSum = 0;
  let edges = 0;
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const value = values[gy * cols + gx];
      if (gx + 1 < cols) {
        detailSum += Math.abs(value - values[gy * cols + gx + 1]);
        edges += 1;
      }
      if (gy + 1 < rows) {
        detailSum += Math.abs(value - values[(gy + 1) * cols + gx]);
        edges += 1;
      }
    }
  }

  const count = cols * rows;
  return {
    width,
    height,
    stepX,
    stepY,
    cols,
    rows,
    luma: count > 0 ? lumaSum / count : 0,
    detail: edges > 0 ? detailSum / edges : 0,
    values,
  };
}

function motionBetween(prev: SampledFrame | undefined, current: SampledFrame): number | undefined {
  if (
    !prev ||
    prev.width !== current.width ||
    prev.height !== current.height ||
    prev.stepX !== current.stepX ||
    prev.stepY !== current.stepY ||
    prev.values.length !== current.values.length
  ) {
    return undefined;
  }
  let sum = 0;
  for (let i = 0; i < current.values.length; i++) {
    sum += Math.abs(current.values[i] - prev.values[i]);
  }
  return current.values.length > 0 ? sum / current.values.length : undefined;
}

function createState(source?: SourceType): CameraHealthState {
  return { source, state: 'ok' };
}

function clearTracking(state: CameraHealthState): void {
  state.state = 'ok';
  state.stateSince = undefined;
  state.blackSince = undefined;
  state.coveredSince = undefined;
  state.lowMotionSince = undefined;
  state.okSince = undefined;
  state.prev = undefined;
  state.prevAt = undefined;
}

/**
 * 有状态的画面健康监控器。main 只需在每帧 detect 时调用 `check()`，
 * 把返回的 FrameHealth 放入 DetectResult.frameHealth；停止/切源时调用 reset(cameraId)。
 * 非线程安全（主进程单线程按序调用即可）。
 */
export class FrameHealthMonitor {
  private readonly options: ResolvedOptions;
  private readonly cameras = new Map<string, CameraHealthState>();

  constructor(options: FrameHealthOptions = {}) {
    this.options = {
      blackLuma: options.blackLuma ?? FRAME_HEALTH_DEFAULTS.blackLuma,
      coveredDetail: options.coveredDetail ?? FRAME_HEALTH_DEFAULTS.coveredDetail,
      frozenMotion: options.frozenMotion ?? FRAME_HEALTH_DEFAULTS.frozenMotion,
      abnormalConfirmMs: options.abnormalConfirmMs ?? FRAME_HEALTH_DEFAULTS.abnormalConfirmMs,
      frozenConfirmMs: options.frozenConfirmMs ?? FRAME_HEALTH_DEFAULTS.frozenConfirmMs,
      recoveryConfirmMs: options.recoveryConfirmMs ?? FRAME_HEALTH_DEFAULTS.recoveryConfirmMs,
    };
  }

  check(input: FrameHealthCheckInput): FrameHealth {
    const now = Number.isFinite(input.now) ? (input.now as number) : Date.now();
    const cameraKey = typeof input.cameraId === 'string' && input.cameraId ? input.cameraId : '';
    let camera = this.cameras.get(cameraKey);
    if (!camera) {
      camera = createState(input.source);
      this.cameras.set(cameraKey, camera);
    } else if (camera.source !== input.source) {
      // 视频源切换（例如 file → webcam）：清空上一来源的状态与冻结追踪。
      clearTracking(camera);
      camera.source = input.source;
    }

    let sampled: SampledFrame;
    try {
      sampled = sampleImage(decodeJpeg(input.jpeg));
    } catch (error) {
      // 单帧读取失败不代表画面异常：保持当前已确认状态与起始时间，仅回传 detail。
      return {
        state: camera.state,
        ...(camera.state !== 'ok' && camera.stateSince !== undefined
          ? { since: camera.stateSince }
          : {}),
        detail: `画面读取失败：${errorMessage(error)}`,
      };
    }

    const motion = motionBetween(camera.prev, sampled);
    const freezeEnabled = input.source === 'webcam' || input.source === 'rtsp';
    const black = sampled.luma < this.options.blackLuma;
    const covered = !black && sampled.detail < this.options.coveredDetail;
    const frozen =
      freezeEnabled && motion !== undefined && motion < this.options.frozenMotion;

    // 原始条件的起始时间（各条件独立计时）。
    camera.blackSince = black ? (camera.blackSince ?? now) : undefined;
    camera.coveredSince = covered ? (camera.coveredSince ?? now) : undefined;
    if (frozen) {
      // 第一帧“与上一帧几乎相同”时，冻结至少从上一帧就开始了。
      if (camera.lowMotionSince === undefined) camera.lowMotionSince = camera.prevAt ?? now;
    } else {
      camera.lowMotionSince = undefined;
    }

    // 优先级：黑屏 > 遮挡 > 冻结 > 正常。
    const target: FrameHealthState = black
      ? 'black'
      : covered
        ? 'covered'
        : frozen
          ? 'frozen'
          : 'ok';
    if (target === 'ok') camera.okSince = camera.okSince ?? now;
    else camera.okSince = undefined;

    if (target !== camera.state) {
      const since =
        target === 'ok'
          ? camera.okSince
          : target === 'black'
            ? camera.blackSince
            : target === 'covered'
              ? camera.coveredSince
              : camera.lowMotionSince;
      const holdMs =
        target === 'ok'
          ? this.options.recoveryConfirmMs
          : target === 'frozen'
            ? this.options.frozenConfirmMs
            : this.options.abnormalConfirmMs;
      if (since !== undefined && now - since >= holdMs) {
        camera.state = target;
        camera.stateSince = target === 'ok' ? undefined : since;
      }
    }

    camera.prev = sampled;
    camera.prevAt = now;

    const result: FrameHealth = { state: camera.state, luma: round2(sampled.luma) };
    if (motion !== undefined) result.motion = round2(motion);
    if (camera.state !== 'ok' && camera.stateSince !== undefined) {
      result.since = camera.stateSince;
    }
    return result;
  }

  /** 清空某 camera 的状态；不传 cameraId 时清空全部。 */
  reset(cameraId?: string): void {
    if (cameraId === undefined) this.cameras.clear();
    else this.cameras.delete(cameraId);
  }
}
