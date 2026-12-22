/**
 * 安修卫士 — 视觉推理 worker_threads 入口
 *
 * 主进程用法：
 *   new Worker('<dist-electron>/vision-worker.cjs', {
 *     workerData: { modelDir: '<models 目录绝对路径>' },
 *   });
 *   worker.postMessage({ id: 1, jpeg: Uint8Array });
 *   worker.on('message', (res: VisionWorkerResponse) => { ... });
 *
 * 行为约定（与 src/shared/types.ts 的 VisionWorkerRequest / VisionWorkerResponse 一致）：
 * - 启动即并行加载三个 ONNX session；等待加载期间到达的消息会排队。
 * - 消息严格 FIFO 串行处理，逐条回传 { id, ok, result | error }；响应顺序与请求顺序一致。
 * - 任何请求级错误（坏 JPEG、非法请求、模型加载/推理失败）都以 { ok:false, error } 回传，
 *   不抛出、不退出 worker；后续请求继续处理。
 * - 输出：coco 仅 person / cell phone，ppe 全部 5 类，pose 单独返回 17 关键点；
 *   所有坐标已归一化到 0..1。
 */

import { parentPort, workerData } from 'node:worker_threads';
import type { VisionWorkerRequest, VisionWorkerResponse } from '../shared/types';
import { VisionEngine, resolveModelDir } from './engine';

interface VisionWorkerInitData {
  modelDir?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 从任意消息里安全取出可回传的 id（非法时用 -1）。 */
function extractId(raw: unknown): number {
  if (raw && typeof raw === 'object') {
    const id = (raw as { id?: unknown }).id;
    if (typeof id === 'number' && Number.isFinite(id)) return id;
  }
  return -1;
}

/**
 * 校验并归一化请求。接受 Uint8Array / Buffer（结构化克隆后为 Uint8Array）、
 * ArrayBuffer 或任意 ArrayBufferView；空数据直接报错。
 */
function normalizeRequest(raw: unknown): VisionWorkerRequest {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid vision request: expected an object with { id, jpeg }');
  }
  const record = raw as { id?: unknown; jpeg?: unknown };
  if (typeof record.id !== 'number' || !Number.isFinite(record.id)) {
    throw new Error('Invalid vision request: id must be a finite number');
  }
  const jpeg = record.jpeg;
  let bytes: Uint8Array;
  if (jpeg instanceof Uint8Array) {
    bytes = jpeg;
  } else if (jpeg instanceof ArrayBuffer) {
    bytes = new Uint8Array(jpeg);
  } else if (ArrayBuffer.isView(jpeg)) {
    bytes = new Uint8Array(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  } else {
    throw new Error('Invalid vision request: jpeg must be a Uint8Array');
  }
  if (bytes.byteLength === 0) {
    throw new Error('Invalid vision request: jpeg is empty');
  }
  return { id: record.id, jpeg: bytes };
}

function startWorker(port: NonNullable<typeof parentPort>): void {
  const initData: VisionWorkerInitData = (workerData ?? {}) as VisionWorkerInitData;
  const explicitModelDir =
    typeof initData.modelDir === 'string' && initData.modelDir.trim() !== ''
      ? initData.modelDir
      : undefined;
  const modelDir = resolveModelDir(explicitModelDir);
  const engineReady: Promise<VisionEngine> = VisionEngine.create({ modelDir });

  // 启动即加载（预热）。失败信息保留给每个请求回传；这里额外挂一个 catch，
  // 避免在首个请求到达之前出现未处理的 Promise rejection。
  engineReady.catch((error) => {
    console.error(`[vision-worker] model initialization failed: ${errorMessage(error)}`);
  });

  async function handleMessage(raw: unknown): Promise<VisionWorkerResponse> {
    const id = extractId(raw);
    try {
      const request = normalizeRequest(raw);
      let engine: VisionEngine;
      try {
        engine = await engineReady;
      } catch (error) {
        throw new Error(`Vision worker initialization failed: ${errorMessage(error)}`);
      }
      const result = await engine.analyzeJpeg(request.jpeg);
      return { id: request.id, ok: true, result };
    } catch (error) {
      return { id, ok: false, error: errorMessage(error) };
    }
  }

  // 严格 FIFO：上一条消息完全处理完（成功或失败）后才处理下一条。
  let queue: Promise<void> = Promise.resolve();
  port.on('message', (raw: unknown) => {
    queue = queue
      .then(async () => {
        const response = await handleMessage(raw);
        port.postMessage(response);
      })
      .catch((error) => {
        // handleMessage 已兜底；这里只可能是 postMessage 等基础设施异常，记录后继续。
        console.error(`[vision-worker] unexpected error: ${errorMessage(error)}`);
      });
  });
}

if (parentPort) {
  startWorker(parentPort);
}
