/**
 * 安修卫士 — ONNX 推理引擎
 *
 * 支持三档模型（modelProfile）：
 * - standard（默认）：coco（人员/手机）+ ppe（安全帽/背心）+ pose（17 关键点），与 v1.0 完全一致；
 * - lite：coco + ppe（不加载/不运行 pose；poses 恒为空，poseMs=0）；
 * - behavior：coco + pose（不加载/不运行 ppe；detections 仅含 coco）。
 *
 * 单帧流程：JPEG 解码 → letterbox(640) → 按档位运行 coco / ppe / pose → 后处理/NMS → 归一化结果。
 * 启动只加载当前档位所需 session；运行期切换档位时按需懒加载缺少的 session（同一 session 的并发
 * 加载会合并为一个 Promise，失败后可重试）。已加载 session 在切换回较窄档位时不卸载（只跳过推理）。
 *
 * 该模块同时被 worker.ts（Electron 主进程的 worker_threads 入口）、
 * scripts/vision-check.mjs 与 tests/vision-inference.test.ts 使用。
 */

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import * as ort from 'onnxruntime-node';
import type {
  ModelProfile,
  RawDetection,
  RawPose,
  VisionFrameResult,
  VisionTimings,
} from '../shared/types';
import { MODEL_PROFILE_MODELS, normalizeModelProfile } from './profiles';
import {
  COCO_CLASS_NAMES,
  COCO_KEPT_CLASS_IDS,
  CONFIDENCE_THRESHOLD,
  INPUT_SIZE,
  MAX_DETECTIONS,
  NMS_IOU_THRESHOLD,
  PPE_CLASS_NAMES,
  PPE_KEPT_CLASS_IDS,
  decodeJpeg,
  letterbox,
  parseDetectOutput,
  parsePoseOutput,
  type ModelOutput,
} from './yolo';

/** 随应用打包的三个 ONNX 模型文件名。 */
export const MODEL_FILES = {
  coco: 'coco-yolo11n.onnx',
  ppe: 'ppe-yolo11n.onnx',
  pose: 'pose-yolo11n.onnx',
} as const;

export type VisionModelKey = keyof typeof MODEL_FILES;
export const VISION_MODEL_KEYS: readonly VisionModelKey[] = ['coco', 'ppe', 'pose'];

export interface VisionEngineOptions {
  /** 模型目录（绝对路径或相对 cwd）。 */
  modelDir: string;
  /** 默认档位，缺省 standard。 */
  modelProfile?: ModelProfile;
  /** 检测/姿态置信度下限，默认 0.15。 */
  confidenceThreshold?: number;
  /** NMS IoU 阈值，默认 0.45。 */
  iouThreshold?: number;
  /** 单模型单帧最多保留数量，默认 300。 */
  maxDetections?: number;
  /**
   * ONNX Runtime execution providers，默认 ['cpu']。
   * 预留给后续 DirectML/GPU 实验（需要对应 ORT 构建支持）。
   */
  executionProviders?: readonly string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasModelFiles(dir: string, keys: readonly VisionModelKey[]): boolean {
  return keys.every((key) => existsSync(join(dir, MODEL_FILES[key])));
}

/**
 * 解析模型目录：
 * 1. 显式传入（workerData.modelDir）优先，原样使用；
 * 2. 否则依次尝试 AR_MODELS_DIR 环境变量、<bundle>/../../models
 *    （dist-electron/vision-worker.cjs 或 src/vision/worker.ts 均指向 <repo>/models）、
 *    Electron 的 process.resourcesPath/models、<cwd>/models，取第一个“当前档位所需模型”齐全的目录。
 */
export function resolveModelDir(
  explicitModelDir?: string | null,
  modelProfile: ModelProfile = 'standard',
): string {
  if (typeof explicitModelDir === 'string' && explicitModelDir.trim() !== '') {
    return resolve(explicitModelDir);
  }
  const profile = normalizeModelProfile(modelProfile);
  const required = MODEL_PROFILE_MODELS[profile];
  const candidates: string[] = [];
  // 与主进程 resolveModelsDir()/README 的 AR_MODELS_DIR 约定保持一致，便于独立运行 worker。
  const envModelDir = process.env.AR_MODELS_DIR;
  if (typeof envModelDir === 'string' && envModelDir.trim() !== '') {
    candidates.push(resolve(envModelDir));
  }
  // 源码 src/vision/worker.ts 与打包后 dist-electron/vision-worker.cjs 都满足 ../../models = <repo>/models。
  // 注意：ESM 环境（vitest）没有 __dirname，用 typeof 保护；esbuild 打包为 CJS 时该分支生效。
  if (typeof __dirname !== 'undefined') {
    candidates.push(resolve(__dirname, '../../models'));
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === 'string' && resourcesPath) {
    candidates.push(resolve(resourcesPath, 'models'));
  }
  candidates.push(resolve(process.cwd(), 'models'));

  const unique = Array.from(new Set(candidates));
  for (const candidate of unique) {
    if (hasModelFiles(candidate, required)) return candidate;
  }
  // 都没找到时返回首个候选，由 VisionEngine.create 给出缺失文件的明确错误。
  return unique[0] ?? resolve(process.cwd(), 'models');
}

/**
 * 视觉推理引擎。创建时只加载默认档位所需 session；其余 session 可后续按需懒加载。
 * 所有错误以异常形式抛出（worker 层捕获并回传 {ok:false,error}）。
 */
export class VisionEngine {
  readonly modelDir: string;
  /** create() 时指定的默认档位（analyzeJpeg 未传 modelProfile 时使用）。 */
  readonly defaultProfile: ModelProfile;

  private readonly sessions: Partial<Record<VisionModelKey, ort.InferenceSession>> = {};
  private readonly loading = new Map<VisionModelKey, Promise<ort.InferenceSession>>();
  private readonly executionProviders: string[];
  private readonly confidenceThreshold: number;
  private readonly iouThreshold: number;
  private readonly maxDetections: number;
  private disposed = false;

  private constructor(
    modelDir: string,
    defaultProfile: ModelProfile,
    thresholds: { confidenceThreshold: number; iouThreshold: number; maxDetections: number },
    executionProviders: string[],
  ) {
    this.modelDir = modelDir;
    this.defaultProfile = defaultProfile;
    this.confidenceThreshold = thresholds.confidenceThreshold;
    this.iouThreshold = thresholds.iouThreshold;
    this.maxDetections = thresholds.maxDetections;
    this.executionProviders = executionProviders;
  }

  /**
   * 创建引擎并加载默认档位所需 session（并行）。任一所需模型缺失/加载失败时释放已加载 session
   * 并抛出带文件名的错误。
   */
  static async create(options: VisionEngineOptions): Promise<VisionEngine> {
    const modelDir = resolve(options.modelDir);
    const defaultProfile = normalizeModelProfile(options.modelProfile);
    const engine = new VisionEngine(
      modelDir,
      defaultProfile,
      {
        confidenceThreshold: options.confidenceThreshold ?? CONFIDENCE_THRESHOLD,
        iouThreshold: options.iouThreshold ?? NMS_IOU_THRESHOLD,
        maxDetections: options.maxDetections ?? MAX_DETECTIONS,
      },
      [...(options.executionProviders ?? ['cpu'])],
    );
    try {
      await engine.ensureSessions(defaultProfile);
    } catch (error) {
      await engine.dispose();
      throw error;
    }
    return engine;
  }

  /**
   * 处理一帧 JPEG，返回当前档位的检测与姿态。
   * detections 顺序：coco（仅 person、cell phone）在前，ppe（5 类）在后，各自按 score 降序；
   * behavior 档无 ppe；lite 档 poses 恒为空。切换档位时若所需 session 尚未加载会先懒加载
   *（懒加载耗时不计入本帧 timings，但计入调用方端到端延迟）。
   *
   * timings 语义：
   * - preprocessMs：JPEG 解码 + letterbox + 构造输入张量；
   * - detectMs：coco +（档位含 ppe 时）ppe 推理及后处理/NMS；
   * - poseMs：pose 推理及后处理/NMS（档位不含 pose 时为 0）；
   * - totalMs：本帧端到端（含上述全部与状态组装）。
   */
  async analyzeJpeg(
    jpegBytes: Uint8Array,
    modelProfile?: ModelProfile,
  ): Promise<VisionFrameResult> {
    if (this.disposed) throw new Error('VisionEngine has been disposed');
    const profile = normalizeModelProfile(modelProfile ?? this.defaultProfile, this.defaultProfile);
    const models = MODEL_PROFILE_MODELS[profile];
    const usePpe = models.includes('ppe');
    const usePose = models.includes('pose');
    await this.ensureSessions(profile);

    const totalStart = performance.now();

    const preprocessStart = performance.now();
    const image = decodeJpeg(jpegBytes);
    const prepared = letterbox(image, INPUT_SIZE);
    const input = new ort.Tensor('float32', prepared.tensor, [1, 3, INPUT_SIZE, INPUT_SIZE]);
    const preprocessMs = performance.now() - preprocessStart;

    const detectStart = performance.now();
    let detections: RawDetection[];
    try {
      const cocoOutput = await this.runModel('coco', input);
      const ppeOutput = usePpe ? await this.runModel('ppe', input) : undefined;
      detections = [
        ...parseDetectOutput(cocoOutput, {
          model: 'coco',
          classNames: COCO_CLASS_NAMES,
          keptClassIds: COCO_KEPT_CLASS_IDS,
          transform: prepared,
          confidenceThreshold: this.confidenceThreshold,
          iouThreshold: this.iouThreshold,
          maxDetections: this.maxDetections,
        }),
        ...(ppeOutput
          ? parseDetectOutput(ppeOutput, {
              model: 'ppe',
              classNames: PPE_CLASS_NAMES,
              keptClassIds: PPE_KEPT_CLASS_IDS,
              transform: prepared,
              confidenceThreshold: this.confidenceThreshold,
              iouThreshold: this.iouThreshold,
              maxDetections: this.maxDetections,
            })
          : []),
      ];
    } catch (error) {
      throw new Error(`Detection stage failed: ${errorMessage(error)}`);
    }
    const detectMs = performance.now() - detectStart;

    let poses: RawPose[] = [];
    let poseMs = 0;
    if (usePose) {
      const poseStart = performance.now();
      try {
        const poseOutput = await this.runModel('pose', input);
        poses = parsePoseOutput(poseOutput, {
          transform: prepared,
          confidenceThreshold: this.confidenceThreshold,
          iouThreshold: this.iouThreshold,
          maxDetections: this.maxDetections,
        });
      } catch (error) {
        throw new Error(`Pose stage failed: ${errorMessage(error)}`);
      }
      poseMs = performance.now() - poseStart;
    }

    const totalMs = performance.now() - totalStart;
    const timings: VisionTimings = { preprocessMs, detectMs, poseMs, totalMs };
    return {
      width: image.width,
      height: image.height,
      detections,
      poses,
      timings,
    };
  }

  /** 释放已加载的 session。可重复调用；进行中的懒加载完成后会自动释放。 */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await Promise.all(
      VISION_MODEL_KEYS.map(async (key) => {
        const session = this.sessions[key];
        if (session) await session.release().catch(() => undefined);
        delete this.sessions[key];
      }),
    );
  }

  /** 确保当前档位所需 session 均已加载；并发调用共享同一加载 Promise。 */
  private async ensureSessions(profile: ModelProfile): Promise<void> {
    if (this.disposed) throw new Error('VisionEngine has been disposed');
    const keys = MODEL_PROFILE_MODELS[profile];
    const missing = keys.filter(
      (key) =>
        !this.sessions[key] &&
        !this.loading.has(key) &&
        !existsSync(join(this.modelDir, MODEL_FILES[key])),
    );
    if (missing.length > 0) {
      throw new Error(
        `Vision model files missing in ${this.modelDir}: ${missing
          .map((key) => MODEL_FILES[key])
          .join(', ')}`,
      );
    }
    const outcomes = await Promise.all(
      keys.map(async (key) => {
        try {
          await this.getOrLoadSession(key);
          return null;
        } catch (error) {
          return { key, error };
        }
      }),
    );
    const failures = outcomes.filter(
      (outcome): outcome is { key: VisionModelKey; error: unknown } => outcome !== null,
    );
    if (failures.length > 0) {
      const details = failures
        .map((failure) => `${MODEL_FILES[failure.key]}: ${errorMessage(failure.error)}`)
        .join('; ');
      throw new Error(`Failed to load ONNX models from ${this.modelDir}: ${details}`);
    }
  }

  private getOrLoadSession(key: VisionModelKey): Promise<ort.InferenceSession> {
    const existing = this.sessions[key];
    if (existing) return Promise.resolve(existing);
    const inFlight = this.loading.get(key);
    if (inFlight) return inFlight;
    const file = join(this.modelDir, MODEL_FILES[key]);
    if (!existsSync(file)) {
      return Promise.reject(new Error(`Vision model file missing: ${file}`));
    }
    const promise = (async (): Promise<ort.InferenceSession> => {
      try {
        const session = await ort.InferenceSession.create(file, {
          executionProviders: [...this.executionProviders],
          graphOptimizationLevel: 'all',
        });
        if (this.disposed) {
          await session.release().catch(() => undefined);
          throw new Error('VisionEngine has been disposed');
        }
        this.sessions[key] = session;
        return session;
      } finally {
        this.loading.delete(key);
      }
    })();
    this.loading.set(key, promise);
    return promise;
  }

  private async runModel(key: VisionModelKey, input: ort.Tensor): Promise<ModelOutput> {
    const session = this.sessions[key];
    if (!session) {
      throw new Error(`ONNX model ${MODEL_FILES[key]} is not loaded`);
    }
    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];
    if (!inputName || !outputName) {
      throw new Error(`ONNX model ${MODEL_FILES[key]} has no input or output`);
    }
    let outputs: ort.InferenceSession.ReturnType;
    try {
      outputs = await session.run({ [inputName]: input });
    } catch (error) {
      throw new Error(`Inference failed for ${MODEL_FILES[key]}: ${errorMessage(error)}`);
    }
    const value = outputs[outputName];
    if (!value) {
      throw new Error(`ONNX model ${MODEL_FILES[key]} did not return output ${outputName}`);
    }
    if (value.type !== 'float32' || !(value.data instanceof Float32Array)) {
      throw new Error(
        `ONNX model ${MODEL_FILES[key]} returned ${String(value.type)} data; expected float32`,
      );
    }
    return { dims: value.dims, data: value.data };
  }
}
