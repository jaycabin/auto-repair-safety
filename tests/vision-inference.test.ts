/**
 * 视觉推理冒烟 / 集成测试（真实 ONNX 模型，CPU）：
 * 1. 直接调用 VisionEngine 对 tests/fixtures/sample-ppe.jpg 实跑三个模型；
 * 2. 用 esbuild 临时打包 src/vision/worker.ts 为 vision-worker.cjs，
 *    通过 worker_threads 验证真实 worker 协议：结果、错误回传、FIFO、坏图后继续、640 宽 JPEG。
 *
 * 本机（CPU）单帧约 0.3s、模型加载约 1s，测试 timeout 统一放宽到 120s。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { encode as encodeJpeg } from 'jpeg-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  NormalizedBox,
  VisionFrameResult,
  VisionWorkerRequest,
  VisionWorkerResponse,
} from '../src/shared/types';
import { VisionEngine, resolveModelDir } from '../src/vision/engine';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE_PATH = join(repoRoot, 'tests', 'fixtures', 'sample-ppe.jpg');
const MODEL_DIR = join(repoRoot, 'models');
const TEST_TIMEOUT = 120_000;

const COCO_LABELS = ['person', 'cell phone'];
const PPE_LABELS = ['hat', 'nohat', 'novest', 'person', 'vest'];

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
    expect(detection.model === 'coco' || detection.model === 'ppe').toBe(true);
    const allowed = detection.model === 'coco' ? COCO_LABELS : PPE_LABELS;
    expect(allowed).toContain(detection.label);
    expect(detection.score).toBeGreaterThanOrEqual(0.15);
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

    // 样例图中没有手机；coco 的 suitcase(28) 检测（画面右下工具箱）必须被过滤。
    expect(result.detections.some((detection) => detection.label === 'suitcase')).toBe(false);
    expect(result.detections.some((detection) => detection.label === 'car')).toBe(false);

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
/* worker_threads 端到端                                               */
/* ------------------------------------------------------------------ */

interface WorkerClient {
  worker: Worker;
  post(request: VisionWorkerRequest, timeoutMs?: number): Promise<VisionWorkerResponse>;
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
  let worker: Worker | undefined;
  const sampleJpeg = readFileSync(SAMPLE_PATH);
  const sampleBytes = new Uint8Array(sampleJpeg);

  function spawnWorker(modelDir?: string): Worker {
    const workerData = modelDir === undefined ? {} : { modelDir };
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
  }, TEST_TIMEOUT);

  afterAll(async () => {
    for (const activeWorker of workers) {
      activeWorker.removeAllListeners();
      await activeWorker.terminate().catch(() => undefined);
    }
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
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
});
