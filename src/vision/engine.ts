/**
 * 安修卫士 — ONNX 推理引擎
 *
 * 支持三档模型（modelProfile）：
 * - standard（默认）：coco（人员/手机）+ ppe（安全帽/背心）+ pose（17 关键点），与 v1.0 完全一致；
 * - lite：coco + ppe（不加载/不运行 pose；poses 恒为空，poseMs=0）；
 * - behavior：coco + pose（不加载/不运行 ppe；detections 仅含 coco）。
 *
 * 单帧流程：JPEG 解码 → letterbox(640) → 按档位运行 coco / ppe / pose → 后处理/NMS → 归一化结果
 * →（可选，按 enabledExtendedRules）扩展启发式证据 fire/smoke/goggles/gloves/mask。
 * coco 保留 person / cell phone / car / motorcycle / bus / truck；车辆类由分析器做车辆接近规则。
 * 启动只加载当前档位所需 session；运行期切换档位时按需懒加载缺少的 session（同一 session 的并发
 * 加载会合并为一个 Promise，失败后可重试）。已加载 session 在切换回较窄档位时不卸载（只跳过推理）。
 *
 * 线程策略（v1.2 F1-a）：ONNX Runtime 默认按逻辑核数建线程池；20 逻辑核机器上三个模型 ×
 * analysisFps=3 持续推理会占满全部逻辑核，饿死 Electron 主进程、MediaRecorder 与 ffmpeg。
 * 因此每个 InferenceSession 显式限制 intra-op 线程数（默认最多 4，且至少给系统留 1 个逻辑核），
 * inter-op 固定 1。推理行为/模型/档位/懒加载逻辑均不变，只限制 CPU 并行度。
 *
 * 该模块同时被 worker.ts（Electron 主进程的 worker_threads 入口）、
 * scripts/vision-check.mjs 与 tests/vision-inference.test.ts 使用。
 */

import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import * as ort from 'onnxruntime-node';
import type {
  ExtendedRuleKey,
  ModelProfile,
  RawDetection,
  RawPose,
  VisionFrameResult,
  VisionTimings,
} from '../shared/types';
import { ExtendedHeuristics } from './heuristics';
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

/**
 * ONNX Runtime 单 session 的 intra-op 线程数上限。
 * 3 个模型串行推理，限制为 4 后最多占用 4 个逻辑核，给主进程/渲染/MediaRecorder/ffmpeg 留出余量。
 */
export const MAX_INTRA_OP_THREADS = 4;
/** inter-op 线程数固定为 1（单模型顺序执行，不需要算子间并行线程）。 */
export const DEFAULT_INTER_OP_THREADS = 1;

/**
 * 计算默认 intra-op 线程数：min(4, max(1, 逻辑核数 - 1))。
 * - 20 核 → 4（T5 建议值）；8 核 → 4；5 核 → 4；
 * - 4 核 → 3、3 核 → 2、2 核 → 1、1 核 → 1：始终至少留 1 个逻辑核给主进程/渲染/ffmpeg。
 */
export function resolveIntraOpThreads(logicalCores: number = availableParallelism()): number {
  const cores =
    Number.isFinite(logicalCores) && logicalCores > 0
      ? Math.floor(logicalCores)
      : availableParallelism();
  return Math.max(1, Math.min(MAX_INTRA_OP_THREADS, cores - 1));
}

/** 默认 intra-op 线程数（模块加载时按当前机器逻辑核数计算，供报告/测试引用）。 */
export const DEFAULT_INTRA_OP_THREADS = resolveIntraOpThreads();

function normalizeThreadCount(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return fallback;
  // 覆盖值也不允许超过本机逻辑核数，避免调优参数误配造成超卖。
  const ceiling = Math.max(1, availableParallelism());
  return Math.max(1, Math.min(Math.floor(value), ceiling));
}

/** 单帧推理可选参数（v1.2）。 */
export interface VisionAnalyzeOptions {
  /**
   * 当前启用的扩展规则。仅对 worker 负责的启发式规则生效：
   * goggles/gloves/mask（人员级）与 fire/smoke（场景级）；occupancy/vehicle 由分析器处理，worker 忽略。
   * 缺省或空数组表示不运行启发式扩展检测，结果与 v1.1 一致。
   */
  enabledExtendedRules?: readonly ExtendedRuleKey[];
}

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
  /**
   * 可选：覆盖 ONNX Runtime intra-op 线程数（默认 resolveIntraOpThreads()，见 F1-a）。
   * 仅供测试/性能调优使用，不暴露到 UI/shared 契约。
   */
  intraOpNumThreads?: number;
  /**
   * 可选：覆盖 ONNX Runtime inter-op 线程数（默认 1）。
   * 仅供测试/性能调优使用，不暴露到 UI/shared 契约。
   */
  interOpNumThreads?: number;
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
  /** 实际传给每个 InferenceSession 的 intra-op / inter-op 线程数（F1-a；报告/测试可读）。 */
  readonly intraOpNumThreads: number;
  readonly interOpNumThreads: number;

  private readonly sessions: Partial<Record<VisionModelKey, ort.InferenceSession>> = {};
  private readonly loading = new Map<VisionModelKey, Promise<ort.InferenceSession>>();
  private readonly executionProviders: string[];
  private readonly confidenceThreshold: number;
  private readonly iouThreshold: number;
  private readonly maxDetections: number;
  /** 扩展启发式（fire/smoke 时序状态 + PPE 无状态分析）。 */
  private readonly heuristics = new ExtendedHeuristics();
  private disposed = false;

  private constructor(
    modelDir: string,
    defaultProfile: ModelProfile,
    thresholds: { confidenceThreshold: number; iouThreshold: number; maxDetections: number },
    executionProviders: string[],
    threads: { intraOpNumThreads: number; interOpNumThreads: number },
  ) {
    this.modelDir = modelDir;
    this.defaultProfile = defaultProfile;
    this.confidenceThreshold = thresholds.confidenceThreshold;
    this.iouThreshold = thresholds.iouThreshold;
    this.maxDetections = thresholds.maxDetections;
    this.executionProviders = executionProviders;
    this.intraOpNumThreads = threads.intraOpNumThreads;
    this.interOpNumThreads = threads.interOpNumThreads;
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
      {
        intraOpNumThreads: normalizeThreadCount(options.intraOpNumThreads, DEFAULT_INTRA_OP_THREADS),
        interOpNumThreads: normalizeThreadCount(
          options.interOpNumThreads,
          DEFAULT_INTER_OP_THREADS,
        ),
      },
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
   * detections 顺序：coco（person、cell phone、car、motorcycle、bus、truck）在前，
   * ppe（5 类）在后，各自按 score 降序；仅在 options.enabledExtendedRules 含相应规则时，
   * 末尾追加 heuristic 证据（fire/smoke/goggles/gloves/mask）。
   * behavior 档无 ppe；lite 档 poses 恒为空（无姿态 ⇒ 不会产生 goggles/gloves/mask 证据）。
   * 切换档位时若所需 session 尚未加载会先懒加载（懒加载耗时不计入本帧 timings，但计入调用方端到端延迟）。
   *
   * timings 语义：
   * - preprocessMs：JPEG 解码 + letterbox + 构造输入张量；
   * - detectMs：coco +（档位含 ppe 时）ppe 推理及后处理/NMS；
   * - poseMs：pose 推理及后处理/NMS（档位不含 pose 时为 0）；
   * - totalMs：本帧端到端（含上述全部、扩展启发式与状态组装）。
   */
  async analyzeJpeg(
    jpegBytes: Uint8Array,
    modelProfile?: ModelProfile,
    options?: VisionAnalyzeOptions,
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

    // 扩展启发式：仅对请求中列出的规则计算；occupancy/vehicle 交由分析器处理。
    // 启发式属于实验性附加证据，失败不应让整帧检测失败（记录后继续返回基础结果）。
    const enabledExtendedRules = options?.enabledExtendedRules ?? [];
    if (enabledExtendedRules.length > 0) {
      try {
        const heuristicDetections = this.heuristics.analyze({
          image,
          detections,
          poses,
          enabledExtendedRules,
          now: Date.now(),
        });
        if (heuristicDetections.length > 0) detections.push(...heuristicDetections);
      } catch (error) {
        console.warn(`[vision] extended heuristic stage failed: ${errorMessage(error)}`);
      }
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

  /**
   * 重置扩展启发式的时序状态（fire/smoke）。rules 缺省或空数组 = 重置全部；
   * 非空时仅重置列出的规则。帧请求中未启用的场景规则也会自动清空历史。
   */
  resetHeuristics(rules?: readonly ExtendedRuleKey[]): void {
    this.heuristics.reset(rules);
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
          // F1-a：显式限制线程池，避免持续推理占满逻辑核、饿死主进程/渲染/ffmpeg。
          intraOpNumThreads: this.intraOpNumThreads,
          interOpNumThreads: this.interOpNumThreads,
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
