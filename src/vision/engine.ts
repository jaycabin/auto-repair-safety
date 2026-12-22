/**
 * 安修卫士 — ONNX 推理引擎
 *
 * 加载三个 YOLO11n ONNX 模型（cpu execution provider），对单帧 JPEG 做：
 *   JPEG 解码 → letterbox(640) → coco detect + ppe detect + pose → 后处理/NMS → 归一化结果。
 *
 * 该模块同时被 worker.ts（Electron 主进程的 worker_threads 入口）、
 * scripts/vision-check.mjs 与 tests/vision-inference.test.ts 使用。
 */

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import * as ort from 'onnxruntime-node';
import type {
  RawDetection,
  RawPose,
  VisionFrameResult,
  VisionTimings,
} from '../shared/types';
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

function hasAllModelFiles(dir: string): boolean {
  return VISION_MODEL_KEYS.every((key) => existsSync(join(dir, MODEL_FILES[key])));
}

/**
 * 解析模型目录：
 * 1. 显式传入（workerData.modelDir）优先，原样使用；
 * 2. 否则依次尝试 AR_MODELS_DIR 环境变量、<bundle>/../../models
 *    （dist-electron/vision-worker.cjs 或 src/vision/worker.ts 均指向 <repo>/models）、
 *    Electron 的 process.resourcesPath/models、<cwd>/models，取第一个三模型齐全的目录。
 */
export function resolveModelDir(explicitModelDir?: string | null): string {
  if (typeof explicitModelDir === 'string' && explicitModelDir.trim() !== '') {
    return resolve(explicitModelDir);
  }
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
    if (hasAllModelFiles(candidate)) return candidate;
  }
  // 都没找到时返回首个候选，由 VisionEngine.create 给出缺失文件的明确错误。
  return unique[0] ?? resolve(process.cwd(), 'models');
}

/**
 * 视觉推理引擎。创建时加载三个 session；analyzeJpeg 可串行复用。
 * 所有错误以异常形式抛出（worker 层捕获并回传 {ok:false,error}）。
 */
export class VisionEngine {
  readonly modelDir: string;

  private readonly sessions: Record<VisionModelKey, ort.InferenceSession>;
  private readonly confidenceThreshold: number;
  private readonly iouThreshold: number;
  private readonly maxDetections: number;
  private disposed = false;

  private constructor(
    sessions: Record<VisionModelKey, ort.InferenceSession>,
    modelDir: string,
    thresholds: { confidenceThreshold: number; iouThreshold: number; maxDetections: number },
  ) {
    this.sessions = sessions;
    this.modelDir = modelDir;
    this.confidenceThreshold = thresholds.confidenceThreshold;
    this.iouThreshold = thresholds.iouThreshold;
    this.maxDetections = thresholds.maxDetections;
  }

  /**
   * 并行加载三个 ONNX session（本机约 100ms）。
   * 任一模型缺失或加载失败时释放已加载 session 并抛出带文件名的错误。
   */
  static async create(options: VisionEngineOptions): Promise<VisionEngine> {
    const modelDir = resolve(options.modelDir);
    const missing = VISION_MODEL_KEYS.filter(
      (key) => !existsSync(join(modelDir, MODEL_FILES[key])),
    );
    if (missing.length > 0) {
      throw new Error(
        `Vision model files missing in ${modelDir}: ${missing
          .map((key) => MODEL_FILES[key])
          .join(', ')}`,
      );
    }

    const executionProviders = options.executionProviders ?? ['cpu'];
    const loaded = await Promise.all(
      VISION_MODEL_KEYS.map(async (key) => {
        try {
          const session = await ort.InferenceSession.create(join(modelDir, MODEL_FILES[key]), {
            executionProviders: [...executionProviders],
            graphOptimizationLevel: 'all',
          });
          return { key, session, error: undefined as unknown };
        } catch (error) {
          return { key, session: undefined, error };
        }
      }),
    );

    const failed = loaded.filter((entry) => !entry.session);
    if (failed.length > 0) {
      // 释放已成功加载的 session，避免半初始化泄漏。
      await Promise.all(
        loaded
          .filter((entry) => entry.session)
          .map((entry) => entry.session!.release().catch(() => undefined)),
      );
      const details = failed
        .map((entry) => `${MODEL_FILES[entry.key]}: ${errorMessage(entry.error)}`)
        .join('; ');
      throw new Error(`Failed to load ONNX models from ${modelDir}: ${details}`);
    }

    const sessions = {} as Record<VisionModelKey, ort.InferenceSession>;
    for (const entry of loaded) {
      sessions[entry.key] = entry.session as ort.InferenceSession;
    }
    return new VisionEngine(sessions, modelDir, {
      confidenceThreshold: options.confidenceThreshold ?? CONFIDENCE_THRESHOLD,
      iouThreshold: options.iouThreshold ?? NMS_IOU_THRESHOLD,
      maxDetections: options.maxDetections ?? MAX_DETECTIONS,
    });
  }

  /**
   * 处理一帧 JPEG，返回 coco/ppe 检测与 pose 姿态。
   * detections 顺序：coco（仅 person、cell phone）在前，ppe（5 类）在后，各自按 score 降序。
   *
   * timings 语义：
   * - preprocessMs：JPEG 解码 + letterbox + 构造输入张量；
   * - detectMs：coco + ppe 推理及后处理/NMS；
   * - poseMs：pose 推理及后处理/NMS；
   * - totalMs：本帧端到端（含上述全部与状态组装）。
   */
  async analyzeJpeg(jpegBytes: Uint8Array): Promise<VisionFrameResult> {
    if (this.disposed) throw new Error('VisionEngine has been disposed');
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
      const ppeOutput = await this.runModel('ppe', input);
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
        ...parseDetectOutput(ppeOutput, {
          model: 'ppe',
          classNames: PPE_CLASS_NAMES,
          keptClassIds: PPE_KEPT_CLASS_IDS,
          transform: prepared,
          confidenceThreshold: this.confidenceThreshold,
          iouThreshold: this.iouThreshold,
          maxDetections: this.maxDetections,
        }),
      ];
    } catch (error) {
      throw new Error(`Detection stage failed: ${errorMessage(error)}`);
    }
    const detectMs = performance.now() - detectStart;

    const poseStart = performance.now();
    let poses: RawPose[];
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
    const poseMs = performance.now() - poseStart;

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

  /** 释放三个 ONNX session。可重复调用。 */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await Promise.all(
      VISION_MODEL_KEYS.map((key) => this.sessions[key].release().catch(() => undefined)),
    );
  }

  private async runModel(key: VisionModelKey, input: ort.Tensor): Promise<ModelOutput> {
    const session = this.sessions[key];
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
