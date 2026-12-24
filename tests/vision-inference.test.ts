/**
 * 视觉推理冒烟 / 集成测试（真实 ONNX 模型，CPU）：
 * 1. 直接调用 VisionEngine 对 tests/fixtures/sample-ppe.jpg 实跑三个模型；
 * 2. 用 esbuild 临时打包 src/vision/worker.ts 为 vision-worker.cjs，
 *    通过 worker_threads 验证真实 worker 协议：结果、错误回传、FIFO、坏图后继续、640 宽 JPEG。
 *
 * 本机（CPU）单帧约 0.3s、模型加载约 1s，测试 timeout 统一放宽到 120s。
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { encode as encodeJpeg } from 'jpeg-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ExtendedRuleKey,
  ModelProfile,
  NormalizedBox,
  VisionFrameResult,
  VisionWorkerRequest,
  VisionWorkerResetRequest,
  VisionWorkerResponse,
} from '../src/shared/types';
import {
  DEFAULT_INTER_OP_THREADS,
  DEFAULT_INTRA_OP_THREADS,
  MAX_INTRA_OP_THREADS,
  VisionEngine,
  resolveIntraOpThreads,
  resolveModelDir,
} from '../src/vision/engine';

/** 测试侧请求：shared 契约 + 内部档位扩展字段（与 workerProtocol.ts 一致）。 */
interface ProfileRequest extends VisionWorkerRequest {
  modelProfile?: ModelProfile;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE_PATH = join(repoRoot, 'tests', 'fixtures', 'sample-ppe.jpg');
const MODEL_DIR = join(repoRoot, 'models');
const TEST_TIMEOUT = 120_000;

const COCO_LABELS = ['person', 'cell phone', 'car', 'motorcycle', 'bus', 'truck'];
const PPE_LABELS = ['hat', 'nohat', 'novest', 'person', 'vest'];
const HEURISTIC_LABELS = ['goggles', 'nogoggles', 'glove', 'noglove', 'mask', 'nomask', 'fire', 'smoke'];

function expectNormalizedBox(box: NormalizedBox): void {
  for (const value of [box.x, box.y, box.w, box.h]) {
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
    expect(value).toBeLessThanOrEqual(1);
  }
  expect(box.w).toBeGreaterThan(0);
  expect(box.h).toBeGreaterThan(0);
  expect(box.x + box.w).toBeLessThanOrEqual(1 + 1e-9);
  expect(box.y + box.h).toBeLessThanOrEqual(1 + 1e-9);
}

/** 帧结果的结构与取值合法性（不依赖具体样例）。 */
function expectValidFrameResult(result: VisionFrameResult): void {
  expect(result.width).toBeGreaterThan(0);
  expect(result.height).toBeGreaterThan(0);

  for (const detection of result.detections) {
    expect(['coco', 'ppe', 'heuristic']).toContain(detection.model);
    const allowed =
      detection.model === 'coco'
        ? COCO_LABELS
        : detection.model === 'ppe'
          ? PPE_LABELS
          : HEURISTIC_LABELS;
    expect(allowed).toContain(detection.label);
    // 模型检测置信度 >= 0.15；启发式证据是规则内部归一化分数（0..1），低分证据可能低于 0.15。
    if (detection.model === 'heuristic') {
      expect(detection.score).toBeGreaterThanOrEqual(0);
    } else {
      expect(detection.score).toBeGreaterThanOrEqual(0.15);
    }
    expect(detection.score).toBeLessThanOrEqual(1);
    expectNormalizedBox(detection.box);
  }

  for (const pose of result.poses) {
    expect(pose.score).toBeGreaterThanOrEqual(0.15);
    expect(pose.score).toBeLessThanOrEqual(1);
    expect(pose.keypoints).toHaveLength(17);
    for (const keypoint of pose.keypoints) {
      expect(Number.isFinite(keypoint.x)).toBe(true);
      expect(Number.isFinite(keypoint.y)).toBe(true);
      expect(keypoint.x).toBeGreaterThanOrEqual(0);
      expect(keypoint.x).toBeLessThanOrEqual(1);
      expect(keypoint.y).toBeGreaterThanOrEqual(0);
      expect(keypoint.y).toBeLessThanOrEqual(1);
      expect(keypoint.score).toBeGreaterThanOrEqual(0);
      expect(keypoint.score).toBeLessThanOrEqual(1);
    }
    expectNormalizedBox(pose.box);
  }

  const { preprocessMs, detectMs, poseMs, totalMs } = result.timings;
  for (const value of [preprocessMs, detectMs, poseMs, totalMs]) {
    expect(Number.isFinite(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
  }
  expect(preprocessMs + detectMs + poseMs).toBeLessThanOrEqual(totalMs + 1);
}

/** 验收口径：sample-ppe.jpg 上 person、hat、vest 至少各 1 个，pose 至少 1 人。 */
function expectDemoBaseline(result: VisionFrameResult): void {
  expectValidFrameResult(result);

  const coco = result.detections.filter((detection) => detection.model === 'coco');
  const ppe = result.detections.filter((detection) => detection.model === 'ppe');
  const cocoLabels = coco.map((detection) => detection.label);
  const ppeLabels = ppe.map((detection) => detection.label);

  expect(cocoLabels).toContain('person');
  for (const label of cocoLabels) expect(COCO_LABELS).toContain(label);
  expect(ppeLabels).toContain('person');
  expect(ppeLabels).toContain('hat');
  expect(ppeLabels).toContain('vest');
  for (const label of ppeLabels) expect(PPE_LABELS).toContain(label);
  expect(result.poses.length).toBeGreaterThanOrEqual(1);

  // 检测按模型分组：coco 在前、ppe 在后。
  const firstPpe = result.detections.findIndex((detection) => detection.model === 'ppe');
  if (firstPpe >= 0) {
    expect(
      result.detections.slice(0, firstPpe).every((detection) => detection.model === 'coco'),
    ).toBe(true);
  }
}

/** 生成 640 宽的纯色 JPEG，用于验证非样例尺寸/无目标帧也能稳定处理。 */
function makeBlankJpeg(width: number, height: number): Buffer {
  const data = Buffer.alloc(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data[offset] = 18;
    data[offset + 1] = 22;
    data[offset + 2] = 28;
    data[offset + 3] = 255;
  }
  // jpeg-js 的 encode 返回 { data, width, height }（data 为 JPEG 字节），不是裸 Buffer。
  return encodeJpeg({ data, width, height }, 90).data;
}

describe('ONNX 三模型真实推理（CPU，sample-ppe.jpg）', () => {
  let engine: VisionEngine;

  beforeAll(async () => {
    engine = await VisionEngine.create({ modelDir: MODEL_DIR });
  }, TEST_TIMEOUT);

  afterAll(async () => {
    await engine?.dispose();
  }, TEST_TIMEOUT);

  it('coco/ppe/pose 均产出预期类别、17 点姿态与归一化坐标', async () => {
    const jpeg = new Uint8Array(readFileSync(SAMPLE_PATH));
    const result = await engine.analyzeJpeg(jpeg);

    expect(result.width).toBe(960);
    expect(result.height).toBe(641);
    expectDemoBaseline(result);

    // 样例图中没有手机；coco 的非保留类（suitcase 工具箱、bicycle 等）必须被过滤。
    expect(result.detections.some((detection) => detection.label === 'suitcase')).toBe(false);
    expect(result.detections.some((detection) => detection.label === 'bicycle')).toBe(false);
    // 车辆类现在属于保留类：若样例中有检出，标签必须合法；没有也不能凭空出现。
    for (const label of ['car', 'motorcycle', 'bus', 'truck']) {
      expect(
        result.detections.filter((detection) => detection.label === label).every((detection) => detection.model === 'coco'),
      ).toBe(true);
    }
    // 未传 enabledExtendedRules：不产生启发式证据（v1.1 行为不受影响）。
    expect(result.detections.some((detection) => detection.model === 'heuristic')).toBe(false);

    const coco = result.detections.filter((detection) => detection.model === 'coco');
    const ppe = result.detections.filter((detection) => detection.model === 'ppe');
    expect(coco.filter((detection) => detection.label === 'person').length).toBeGreaterThanOrEqual(1);
    expect(ppe.filter((detection) => detection.label === 'hat').length).toBeGreaterThanOrEqual(1);
    expect(ppe.filter((detection) => detection.label === 'vest').length).toBeGreaterThanOrEqual(1);

    console.log(
      `[vision] sample: coco=${coco.length} (person ${coco.filter((d) => d.label === 'person').length}), ` +
        `ppe=${ppe.length} (hat ${ppe.filter((d) => d.label === 'hat').length}, ` +
        `vest ${ppe.filter((d) => d.label === 'vest').length}, ` +
        `person ${ppe.filter((d) => d.label === 'person').length}), poses=${result.poses.length}, ` +
        `timings: preprocess=${result.timings.preprocessMs.toFixed(1)}ms, ` +
        `detect=${result.timings.detectMs.toFixed(1)}ms, pose=${result.timings.poseMs.toFixed(1)}ms, ` +
        `total=${result.timings.totalMs.toFixed(1)}ms`,
    );
  }, TEST_TIMEOUT);

  it('坏 JPEG 抛错后引擎仍可继续推理', async () => {
    await expect(engine.analyzeJpeg(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(
      /Failed to decode JPEG/,
    );
    const result = await engine.analyzeJpeg(new Uint8Array(readFileSync(SAMPLE_PATH)));
    expectDemoBaseline(result);
  }, TEST_TIMEOUT);

  it('enabledExtendedRules：默认不产生启发式证据；启用后启发式标签/分数合法', async () => {
    const jpeg = new Uint8Array(readFileSync(SAMPLE_PATH));
    const plain = await engine.analyzeJpeg(jpeg);
    expect(plain.detections.some((detection) => detection.model === 'heuristic')).toBe(false);

    // 主进程会原样传入 occupancy/vehicle（T1 契约：worker 忽略这两个键，不产生启发式证据）。
    const analyzerOnly = await engine.analyzeJpeg(jpeg, 'standard', {
      enabledExtendedRules: ['occupancy', 'vehicle'],
    });
    expectValidFrameResult(analyzerOnly);
    expect(analyzerOnly.detections.some((detection) => detection.model === 'heuristic')).toBe(false);

    const extended = await engine.analyzeJpeg(jpeg, 'standard', {
      enabledExtendedRules: ['fire', 'smoke', 'goggles', 'gloves', 'mask'],
    });
    expectValidFrameResult(extended);
    // 基础检测不因启发式而缺失。
    expect(extended.detections.some((d) => d.model === 'coco' && d.label === 'person')).toBe(true);
    expect(extended.detections.some((d) => d.model === 'ppe' && d.label === 'hat')).toBe(true);
    for (const detection of extended.detections.filter((d) => d.model === 'heuristic')) {
      expect(HEURISTIC_LABELS).toContain(detection.label);
      expect(Number.isFinite(detection.score)).toBe(true);
      expect(detection.score).toBeGreaterThanOrEqual(0);
      expect(detection.score).toBeLessThanOrEqual(1);
    }
  }, TEST_TIMEOUT);

  it('lite 档无姿态：即使请求 goggles/gloves/mask 也不产生人员 PPE 启发式证据', async () => {
    const lite = await VisionEngine.create({ modelDir: MODEL_DIR, modelProfile: 'lite' });
    try {
      const jpeg = new Uint8Array(readFileSync(SAMPLE_PATH));
      const result = await lite.analyzeJpeg(jpeg, 'lite', {
        enabledExtendedRules: ['goggles', 'gloves', 'mask', 'fire', 'smoke'],
      });
      expect(result.poses).toEqual([]);
      expectValidFrameResult(result);
      const ppeHeuristicLabels = new Set([
        'goggles',
        'nogoggles',
        'glove',
        'noglove',
        'mask',
        'nomask',
      ]);
      expect(
        result.detections.some(
          (detection) => detection.model === 'heuristic' && ppeHeuristicLabels.has(detection.label),
        ),
      ).toBe(false);
    } finally {
      await lite.dispose();
    }
  }, TEST_TIMEOUT);
});

/* ------------------------------------------------------------------ */
/* ONNX Runtime 线程限制（F1-a）                                       */
/* ------------------------------------------------------------------ */

describe('ONNX Runtime 线程限制（F1-a）', () => {
  it('resolveIntraOpThreads：上限 4、为系统至少留 1 个逻辑核、下限 1', () => {
    expect(MAX_INTRA_OP_THREADS).toBe(4);
    expect(DEFAULT_INTER_OP_THREADS).toBe(1);
    expect(resolveIntraOpThreads(20)).toBe(4);
    expect(resolveIntraOpThreads(8)).toBe(4);
    expect(resolveIntraOpThreads(5)).toBe(4);
    expect(resolveIntraOpThreads(4)).toBe(3);
    expect(resolveIntraOpThreads(3)).toBe(2);
    expect(resolveIntraOpThreads(2)).toBe(1);
    expect(resolveIntraOpThreads(1)).toBe(1);
    // 非法输入回退到当前机器默认值。
    expect(resolveIntraOpThreads(0)).toBe(DEFAULT_INTRA_OP_THREADS);
    expect(resolveIntraOpThreads(Number.NaN)).toBe(DEFAULT_INTRA_OP_THREADS);
    expect(resolveIntraOpThreads(-8)).toBe(DEFAULT_INTRA_OP_THREADS);

    const cores = availableParallelism();
    expect(DEFAULT_INTRA_OP_THREADS).toBe(Math.max(1, Math.min(MAX_INTRA_OP_THREADS, cores - 1)));
    expect(DEFAULT_INTRA_OP_THREADS).toBeGreaterThanOrEqual(1);
    expect(DEFAULT_INTRA_OP_THREADS).toBeLessThanOrEqual(MAX_INTRA_OP_THREADS);
    // 多核机器至少留 1 个逻辑核给主进程/渲染/ffmpeg。
    if (cores > 1) expect(DEFAULT_INTRA_OP_THREADS).toBeLessThan(cores);
  });

  it('VisionEngine 默认会话线程数 = 默认策略（本机 20 核 → 4/1），限制后检测结果仍符合基线', async () => {
    const engine = await VisionEngine.create({ modelDir: MODEL_DIR });
    try {
      expect(engine.intraOpNumThreads).toBe(DEFAULT_INTRA_OP_THREADS);
      expect(engine.interOpNumThreads).toBe(DEFAULT_INTER_OP_THREADS);
      if (availableParallelism() >= 5) expect(engine.intraOpNumThreads).toBe(4);
      const jpeg = new Uint8Array(readFileSync(SAMPLE_PATH));
      const result = await engine.analyzeJpeg(jpeg);
      expectDemoBaseline(result);
    } finally {
      await engine.dispose();
    }
  }, TEST_TIMEOUT);

  it('线程数可显式覆盖（测试/调优用），覆盖后仍可正常推理；非法值回退默认', async () => {
    // 覆盖值仍会被限制在本机逻辑核数以内：2 核 CI 上 3 会被夹到 2。
    const cores = availableParallelism();
    const custom = await VisionEngine.create({
      modelDir: MODEL_DIR,
      intraOpNumThreads: 2,
      interOpNumThreads: 3,
    });
    try {
      expect(custom.intraOpNumThreads).toBe(Math.max(1, Math.min(2, cores)));
      expect(custom.interOpNumThreads).toBe(Math.max(1, Math.min(3, cores)));
      const result = await custom.analyzeJpeg(new Uint8Array(readFileSync(SAMPLE_PATH)));
      expectDemoBaseline(result);
    } finally {
      await custom.dispose();
    }

    const invalid = await VisionEngine.create({
      modelDir: MODEL_DIR,
      intraOpNumThreads: 0,
      interOpNumThreads: Number.NaN,
    });
    try {
      expect(invalid.intraOpNumThreads).toBe(DEFAULT_INTRA_OP_THREADS);
      expect(invalid.interOpNumThreads).toBe(DEFAULT_INTER_OP_THREADS);
    } finally {
      await invalid.dispose();
    }
  }, TEST_TIMEOUT);
});

describe('resolveModelDir 回退顺序', () => {
  it('显式 modelDir 优先；未显式传入时支持 AR_MODELS_DIR', () => {
    const explicit = join(repoRoot, 'some-explicit-model-dir');
    expect(resolveModelDir(explicit)).toBe(explicit);

    const previous = process.env.AR_MODELS_DIR;
    try {
      process.env.AR_MODELS_DIR = MODEL_DIR;
      expect(resolveModelDir()).toBe(MODEL_DIR);
      expect(resolveModelDir(MODEL_DIR)).toBe(MODEL_DIR);
    } finally {
      if (previous === undefined) delete process.env.AR_MODELS_DIR;
      else process.env.AR_MODELS_DIR = previous;
    }
  });
});

/* ------------------------------------------------------------------ */
/* 模型档位（modelProfile）                                            */
/* ------------------------------------------------------------------ */

describe('模型档位（modelProfile）', () => {
  it('lite：只跑 coco+ppe，poses 为空、poseMs=0；切 standard 时懒加载姿态', async () => {
    const engine = await VisionEngine.create({ modelDir: MODEL_DIR, modelProfile: 'lite' });
    try {
      const jpeg = new Uint8Array(readFileSync(SAMPLE_PATH));
      const lite = await engine.analyzeJpeg(jpeg); // 未传档位 → 使用引擎默认 lite
      expect(lite.poses).toEqual([]);
      expect(lite.timings.poseMs).toBe(0);
      expect(lite.detections.some((d) => d.model === 'coco' && d.label === 'person')).toBe(true);
      expect(lite.detections.some((d) => d.model === 'ppe' && d.label === 'hat')).toBe(true);
      expectValidFrameResult(lite);

      const standard = await engine.analyzeJpeg(jpeg, 'standard');
      expect(standard.poses.length).toBeGreaterThanOrEqual(1);
      expect(standard.detections.some((d) => d.model === 'ppe' && d.label === 'vest')).toBe(true);
      expect(standard.detections.some((d) => d.model === 'coco' && d.label === 'person')).toBe(true);
      expect(standard.timings.poseMs).toBeGreaterThan(0);
    } finally {
      await engine.dispose();
    }
  }, TEST_TIMEOUT);

  it('behavior：只跑 coco+pose、无 ppe；并发切 lite/standard 懒加载 ppe 不冲突；可切回 behavior', async () => {
    const engine = await VisionEngine.create({ modelDir: MODEL_DIR, modelProfile: 'behavior' });
    try {
      const jpeg = new Uint8Array(readFileSync(SAMPLE_PATH));
      const behavior = await engine.analyzeJpeg(jpeg);
      expect(behavior.poses.length).toBeGreaterThanOrEqual(1);
      expect(behavior.detections.filter((d) => d.model === 'ppe')).toHaveLength(0);
      expect(behavior.detections.some((d) => d.model === 'coco' && d.label === 'person')).toBe(true);
      expect(behavior.detections.some((d) => d.model === 'coco' && d.label === 'cell phone')).toBe(false);
      expectValidFrameResult(behavior);

      // 并发请求两个都需要懒加载 ppe 的档位：加载 Promise 合并，不应重复初始化/报错。
      const [lite, standard] = await Promise.all([
        engine.analyzeJpeg(jpeg, 'lite'),
        engine.analyzeJpeg(jpeg, 'standard'),
      ]);
      expect(lite.poses).toEqual([]);
      expect(lite.timings.poseMs).toBe(0);
      expect(lite.detections.some((d) => d.model === 'ppe' && d.label === 'hat')).toBe(true);
      expect(standard.poses.length).toBeGreaterThanOrEqual(1);
      expect(standard.detections.some((d) => d.model === 'ppe' && d.label === 'hat')).toBe(true);
      expectValidFrameResult(lite);
      expectValidFrameResult(standard);

      // 切回 behavior：ppe session 保留在内存但跳过推理。
      const back = await engine.analyzeJpeg(jpeg, 'behavior');
      expect(back.detections.filter((d) => d.model === 'ppe')).toHaveLength(0);
      expect(back.poses.length).toBeGreaterThanOrEqual(1);
    } finally {
      await engine.dispose();
    }
  }, TEST_TIMEOUT);
});

/* ------------------------------------------------------------------ */
/* worker_threads 端到端                                               */
/* ------------------------------------------------------------------ */

type ResetRequest = VisionWorkerResetRequest;

interface WorkerClient {
  worker: Worker;
  post(request: ProfileRequest | ResetRequest, timeoutMs?: number): Promise<VisionWorkerResponse>;
}

function waitForResponse(
  worker: Worker,
  id: number,
  timeoutMs: number = 90_000,
): Promise<VisionWorkerResponse> {
  return new Promise((resolvePromise, rejectPromise) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
    };
    const onMessage = (message: unknown): void => {
      if (!message || typeof message !== 'object') return;
      const response = message as VisionWorkerResponse;
      if (response.id !== id) return;
      cleanup();
      resolvePromise(response);
    };
    const onError = (error: Error): void => {
      cleanup();
      rejectPromise(error);
    };
    const onExit = (code: number): void => {
      cleanup();
      rejectPromise(new Error(`worker exited (code ${code}) before responding to id=${id}`));
    };
    timer = setTimeout(() => {
      cleanup();
      rejectPromise(new Error(`worker response timeout for id=${id}`));
    }, timeoutMs);
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
  });
}

describe('vision worker（worker_threads 端到端）', () => {
  const workers: Worker[] = [];
  let tempRoot = '';
  let workerFile = '';
  let clientFile = '';
  let worker: Worker | undefined;
  const sampleJpeg = readFileSync(SAMPLE_PATH);
  const sampleBytes = new Uint8Array(sampleJpeg);

  function spawnWorker(modelDir?: string, modelProfile?: ModelProfile): Worker {
    const workerData: { modelDir?: string; modelProfile?: ModelProfile } = {};
    if (modelDir !== undefined) workerData.modelDir = modelDir;
    if (modelProfile !== undefined) workerData.modelProfile = modelProfile;
    const created = new Worker(workerFile, { workerData });
    // 常驻 error 监听，避免响应等待结束后出现未处理的 worker error 事件。
    created.on('error', (error) => {
      console.error('[vision-test] worker error:', error);
    });
    workers.push(created);
    return created;
  }

  function clientFor(activeWorker: Worker): WorkerClient {
    return {
      worker: activeWorker,
      post: (request, timeoutMs) => {
        const pending = waitForResponse(activeWorker, request.id, timeoutMs);
        activeWorker.postMessage(request);
        return pending;
      },
    };
  }

  beforeAll(async () => {
    // 临时产物放在 node_modules/.cache 下，保证 worker 内 require('onnxruntime-node') 能解析到仓库依赖。
    const cacheRoot = join(repoRoot, 'node_modules', '.cache');
    mkdirSync(cacheRoot, { recursive: true });
    tempRoot = mkdtempSync(join(cacheRoot, 'vision-worker-test-'));
    workerFile = join(tempRoot, 'vision-worker.cjs');
    await build({
      entryPoints: [join(repoRoot, 'src', 'vision', 'worker.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      outfile: workerFile,
      external: ['onnxruntime-node'],
      logLevel: 'silent',
    });
    // VisionClient 集成测试：把 src/main/visionClient.ts 打成 CJS（无 onnxruntime 依赖）。
    clientFile = join(tempRoot, 'vision-client.cjs');
    await build({
      entryPoints: [join(repoRoot, 'src', 'main', 'visionClient.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      outfile: clientFile,
      logLevel: 'silent',
    });
  }, TEST_TIMEOUT);

  afterAll(async () => {
    for (const activeWorker of workers) {
      activeWorker.removeAllListeners();
      await activeWorker.terminate().catch(() => undefined);
    }
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, TEST_TIMEOUT);

  it('样例图经 worker 返回完整 VisionFrameResult（与引擎直跑口径一致）', async () => {
    worker = spawnWorker(MODEL_DIR);
    const client = clientFor(worker);
    const response = await client.post({ id: 1, jpeg: sampleBytes });

    expect(response.id).toBe(1);
    expect(response.ok).toBe(true);
    expect(response.error).toBeUndefined();
    const result = response.result;
    if (!result) throw new Error('worker 响应缺少 result');
    expect(result.width).toBe(960);
    expect(result.height).toBe(641);
    expectDemoBaseline(result);
    expect(result.poses.length).toBeGreaterThanOrEqual(1);
  }, TEST_TIMEOUT);

  it('FIFO：坏图返回 ok=false，worker 不崩溃，继续处理后续 640 宽 JPEG', async () => {
    const activeWorker = worker ?? spawnWorker(MODEL_DIR);
    const arrival: number[] = [];
    const onMessage = (message: unknown): void => {
      if (!message || typeof message !== 'object') return;
      const id = (message as { id?: unknown }).id;
      if (typeof id === 'number') arrival.push(id);
    };
    activeWorker.on('message', onMessage);
    try {
      const blank640 = makeBlankJpeg(640, 480);
      const pending = [
        waitForResponse(activeWorker, 10),
        waitForResponse(activeWorker, 11),
        waitForResponse(activeWorker, 12),
      ];
      // 三条消息一次性投递：坏图夹在中间，验证严格按序处理、错误不影响后续。
      activeWorker.postMessage({ id: 10, jpeg: sampleBytes } satisfies VisionWorkerRequest);
      activeWorker.postMessage({
        id: 11,
        jpeg: new Uint8Array([1, 2, 3, 4]),
      } satisfies VisionWorkerRequest);
      activeWorker.postMessage({ id: 12, jpeg: blank640 } satisfies VisionWorkerRequest);

      const [first, second, third] = await Promise.all(pending);

      expect(first.id).toBe(10);
      expect(first.ok).toBe(true);
      if (!first.result) throw new Error('id=10 响应缺少 result');
      expectDemoBaseline(first.result);

      expect(second.id).toBe(11);
      expect(second.ok).toBe(false);
      expect(second.result).toBeUndefined();
      expect(second.error).toMatch(/Failed to decode JPEG/);

      expect(third.id).toBe(12);
      expect(third.ok).toBe(true);
      const thirdResult = third.result;
      if (!thirdResult) throw new Error('id=12 响应缺少 result');
      expect(thirdResult.width).toBe(640);
      expect(thirdResult.height).toBe(480);
      expectValidFrameResult(thirdResult);

      expect(arrival).toEqual([10, 11, 12]);
    } finally {
      activeWorker.off('message', onMessage);
    }
  }, TEST_TIMEOUT);

  it('模型目录缺失时返回 {ok:false,error} 且 worker 存活（继续回传错误）', async () => {
    const broken = spawnWorker(join(tempRoot, 'missing-models'));
    const client = clientFor(broken);

    const first = await client.post({ id: 21, jpeg: sampleBytes });
    expect(first.id).toBe(21);
    expect(first.ok).toBe(false);
    expect(first.result).toBeUndefined();
    expect(first.error).toMatch(/initialization failed|missing/i);
    expect(first.error).toMatch(/coco-yolo11n\.onnx|ppe-yolo11n\.onnx|pose-yolo11n\.onnx/);

    const second = await client.post({ id: 22, jpeg: new Uint8Array([1, 2, 3, 4]) });
    expect(second.id).toBe(22);
    expect(second.ok).toBe(false);
    expect(second.error).toBeTruthy();
  }, TEST_TIMEOUT);

  it('模型目录缺失时 reset 仍返回 {id, ok:true} 且无 result（不因模型加载失败卡住）', async () => {
    const broken = spawnWorker(join(tempRoot, 'missing-models'));
    const client = clientFor(broken);
    const reset = await client.post({ id: 23, kind: 'reset' });
    expect(reset.id).toBe(23);
    expect(reset.ok).toBe(true);
    expect(reset.error).toBeUndefined();
    expect(reset.result).toBeUndefined();

    const resetSome = await client.post({ id: 24, kind: 'reset', enabledExtendedRules: ['fire'] });
    expect(resetSome.id).toBe(24);
    expect(resetSome.ok).toBe(true);
    expect(resetSome.result).toBeUndefined();
  }, TEST_TIMEOUT);

  it('未传 workerData.modelDir 时回退到 <repo>/models', async () => {
    // 测试在仓库根目录运行：打包产物位于 node_modules/.cache 下，__dirname/../.. 找不到 models，
    // 会回退到 process.cwd()/models（即 <repo>/models）。
    const fallbackWorker = spawnWorker();
    const client = clientFor(fallbackWorker);
    const response = await client.post({ id: 31, jpeg: sampleBytes });
    expect(response.id).toBe(31);
    expect(response.ok).toBe(true);
    if (!response.result) throw new Error('缺省 modelDir 的 worker 响应缺少 result');
    expectDemoBaseline(response.result);
  }, TEST_TIMEOUT);

  it('请求级 modelProfile：lite 无姿态、behavior 无 PPE、缺省 standard；非法档位回错且 worker 存活', async () => {
    const profileWorker = spawnWorker(MODEL_DIR, 'lite');
    const client = clientFor(profileWorker);

    const lite = await client.post({ id: 40, jpeg: sampleBytes, modelProfile: 'lite' });
    expect(lite.ok).toBe(true);
    const liteResult = lite.result;
    if (!liteResult) throw new Error('lite 响应缺少 result');
    expect(liteResult.poses).toHaveLength(0);
    expect(liteResult.timings.poseMs).toBe(0);
    expect(liteResult.detections.some((d) => d.model === 'ppe' && d.label === 'hat')).toBe(true);
    expectValidFrameResult(liteResult);

    const behavior = await client.post({ id: 41, jpeg: sampleBytes, modelProfile: 'behavior' });
    expect(behavior.ok).toBe(true);
    const behaviorResult = behavior.result;
    if (!behaviorResult) throw new Error('behavior 响应缺少 result');
    expect(behaviorResult.poses.length).toBeGreaterThanOrEqual(1);
    expect(behaviorResult.detections.filter((d) => d.model === 'ppe')).toHaveLength(0);
    expect(behaviorResult.detections.some((d) => d.model === 'coco' && d.label === 'person')).toBe(true);
    expectValidFrameResult(behaviorResult);

    // 请求未带 modelProfile → standard（保持 v1.0 默认行为，即使 worker 以 lite 启动）。
    const standard = await client.post({ id: 42, jpeg: sampleBytes });
    expect(standard.ok).toBe(true);
    if (!standard.result) throw new Error('standard 响应缺少 result');
    expectDemoBaseline(standard.result);

    // 非法档位：请求级错误，worker 不崩溃，后续仍可处理。
    const bad = await client.post({
      id: 43,
      jpeg: sampleBytes,
      modelProfile: 'ultra' as unknown as ModelProfile,
    });
    expect(bad.id).toBe(43);
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/modelProfile/);
    const afterBad = await client.post({ id: 44, jpeg: sampleBytes });
    expect(afterBad.ok).toBe(true);
  }, TEST_TIMEOUT);

  it('enabledExtendedRules 门控与 reset：启发式只在请求时返回；reset 回 {id, ok:true} 无 result；非法列表回错', async () => {
    const extWorker = spawnWorker(MODEL_DIR);
    const client = clientFor(extWorker);

    // 1) 不传 enabledExtendedRules：与 v1.1 一致，无 heuristic 证据。
    const plain = await client.post({ id: 50, jpeg: sampleBytes });
    expect(plain.ok).toBe(true);
    if (!plain.result) throw new Error('id=50 响应缺少 result');
    expect(plain.result.detections.some((d) => d.model === 'heuristic')).toBe(false);
    expectDemoBaseline(plain.result);

    // 2) 请求全部启发式规则：只允许合法启发式标签。
    const extended = await client.post({
      id: 51,
      jpeg: sampleBytes,
      enabledExtendedRules: ['goggles', 'gloves', 'mask', 'fire', 'smoke'],
    });
    expect(extended.ok).toBe(true);
    if (!extended.result) throw new Error('id=51 响应缺少 result');
    expectValidFrameResult(extended.result);
    console.log(
      `[vision-heuristic] sample: ${extended.result.detections
        .filter((d) => d.model === 'heuristic')
        .map((d) => `${d.label}=${d.score.toFixed(2)}`)
        .join(', ') || '(none)'}`,
    );
    for (const detection of extended.result.detections.filter((d) => d.model === 'heuristic')) {
      expect(HEURISTIC_LABELS).toContain(detection.label);
    }

    // 3) reset 缺省（重置全部）：回 ok=true、无 result，worker 继续处理后续帧。
    const resetAll = await client.post({ id: 52, kind: 'reset' });
    expect(resetAll.id).toBe(52);
    expect(resetAll.ok).toBe(true);
    expect(resetAll.error).toBeUndefined();
    expect(resetAll.result).toBeUndefined();

    // 4) reset 指定规则（只重置 fire）同样 ok。
    const resetFire = await client.post({ id: 53, kind: 'reset', enabledExtendedRules: ['fire'] });
    expect(resetFire.id).toBe(53);
    expect(resetFire.ok).toBe(true);
    expect(resetFire.result).toBeUndefined();

    // 5) 只启用 fire：不产生人员 PPE 启发式证据；reset 后仍可正常推理。
    const fireOnly = await client.post({ id: 54, jpeg: sampleBytes, enabledExtendedRules: ['fire'] });
    expect(fireOnly.ok).toBe(true);
    if (!fireOnly.result) throw new Error('id=54 响应缺少 result');
    expectValidFrameResult(fireOnly.result);
    const ppeLabels = new Set(['goggles', 'nogoggles', 'glove', 'noglove', 'mask', 'nomask']);
    for (const detection of fireOnly.result.detections.filter((d) => d.model === 'heuristic')) {
      expect(ppeLabels.has(detection.label)).toBe(false);
      expect(detection.label).toBe('fire');
    }

    // 6) 非法 enabledExtendedRules：请求级错误，worker 不崩溃，后续请求继续。
    for (const badRules of [
      'fire' as unknown as ExtendedRuleKey[],
      ['bogus'] as unknown as ExtendedRuleKey[],
      ['fire', 42] as unknown as ExtendedRuleKey[],
    ]) {
      const bad = await client.post({ id: 55, jpeg: sampleBytes, enabledExtendedRules: badRules });
      expect(bad.id).toBe(55);
      expect(bad.ok).toBe(false);
      expect(bad.error).toMatch(/enabledExtendedRules/);
      expect(bad.result).toBeUndefined();
    }
    const afterBad = await client.post({ id: 56, jpeg: sampleBytes });
    expect(afterBad.ok).toBe(true);
    if (!afterBad.result) throw new Error('id=56 响应缺少 result');
    expectDemoBaseline(afterBad.result);

    // 7) 主进程实际会发送 occupancy/vehicle（已启用的扩展规则子集）：worker 接受但不产生启发式证据。
    const analyzerOnly = await client.post({
      id: 57,
      jpeg: sampleBytes,
      enabledExtendedRules: ['occupancy', 'vehicle'],
    });
    expect(analyzerOnly.ok).toBe(true);
    if (!analyzerOnly.result) throw new Error('id=57 响应缺少 result');
    expect(analyzerOnly.result.detections.some((d) => d.model === 'heuristic')).toBe(false);
    expectDemoBaseline(analyzerOnly.result);
  }, TEST_TIMEOUT);

  it('VisionClient.detect(jpeg, modelProfile)：默认 standard，档位随请求转发', async () => {
    const requireForRepo = createRequire(import.meta.url);
    const { VisionClient } = requireForRepo(clientFile) as {
      VisionClient: new (
        modelDir: string,
        workerPath?: string,
      ) => {
        detect(
          jpeg: Uint8Array,
          modelProfile?: ModelProfile,
          timeoutMs?: number,
        ): Promise<VisionFrameResult>;
        dispose(): void;
      };
    };
    const client = new VisionClient(MODEL_DIR, workerFile);
    try {
      const lite = await client.detect(sampleBytes, 'lite');
      expect(lite.poses).toHaveLength(0);
      expect(lite.detections.some((d) => d.model === 'ppe' && d.label === 'hat')).toBe(true);

      const behavior = await client.detect(sampleBytes, 'behavior');
      expect(behavior.poses.length).toBeGreaterThanOrEqual(1);
      expect(behavior.detections.filter((d) => d.model === 'ppe')).toHaveLength(0);

      // 未传档位 → standard。
      const standard = await client.detect(sampleBytes);
      expectDemoBaseline(standard);
    } finally {
      client.dispose();
      // dispose 为同步 terminate；留出退出时间，避免清理临时目录时与 worker 退出竞态。
      await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    }
  }, TEST_TIMEOUT);
});
