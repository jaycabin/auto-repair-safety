/**
 * 安修卫士 — 视觉推理 worker_threads 入口
 *
 * 主进程用法：
 *   new Worker('<dist-electron>/vision-worker.cjs', {
 *     workerData: { modelDir: '<models 目录绝对路径>', modelProfile: 'standard' },
 *   });
 *   worker.postMessage({ id: 1, jpeg: Uint8Array, enabledExtendedRules: ['fire', 'smoke'] });
 *   worker.postMessage({ id: 2, kind: 'reset' }); // 重置 fire/smoke 时序状态（不带 result）
 *   worker.on('message', (res: VisionWorkerResponse) => { ... });
 *
 * 行为约定（与 src/shared/types.ts 的 VisionWorkerRequest / VisionWorkerResetRequest /
 * VisionWorkerResponse 一致）：
 * - 启动按 workerData.modelProfile（缺省 standard）加载所需 ONNX session；等待加载期间到达的
 *   消息会排队。其它档位所需 session 在收到对应请求时按需懒加载。
 * - 请求可带 modelProfile（缺省 standard，见 workerProtocol.ts 的内部扩展字段；shared 的
 *   VisionWorkerRequest 契约不变）。
 * - 帧请求可带 enabledExtendedRules（缺省/[] = 不运行启发式）。worker 只核对并执行
 *   goggles/gloves/mask/fire/smoke 的启发式证据；occupancy/vehicle 由分析器处理，worker 忽略。
 *   列表中出现未知/非法条目时以 { ok:false, error } 回传，不静默忽略。
 * - 重置消息 { id, kind:'reset', enabledExtendedRules? }：缺省/[] 重置全部时序状态；非空列表
 *   只重置列出的规则。重置不依赖模型初始化，始终回 { id, ok:true }（无 result），
 *   即使 engine 加载失败也不会触发 initialization failed。
 * - 消息严格 FIFO 串行处理，逐条回传 { id, ok, result | error }；响应顺序与请求顺序一致。
 * - 任何请求级错误（坏 JPEG、非法请求、模型加载/推理失败）都以 { ok:false, error } 回传，
 *   不抛出、不退出 worker；后续请求继续处理。
 * - 输出：coco 保留 person / cell phone / car / motorcycle / bus / truck；ppe 全部 5 类
 *   （behavior 档不运行 ppe）；lite 档 poses 为空；所有坐标已归一化到 0..1。
 */

import { parentPort, workerData } from 'node:worker_threads';
import type { ExtendedRuleKey, VisionWorkerResponse } from '../shared/types';
import { EXTENDED_RULE_KEYS } from '../shared/defaults';
import { VisionEngine, resolveModelDir } from './engine';
import { isModelProfile, normalizeModelProfile } from './profiles';
import type {
  NormalizedVisionWorkerMessage,
  NormalizedVisionWorkerRequest,
  NormalizedVisionWorkerResetRequest,
  VisionWorkerInitData,
} from './workerProtocol';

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

function isExtendedRuleKey(value: unknown): value is ExtendedRuleKey {
  return typeof value === 'string' && (EXTENDED_RULE_KEYS as readonly string[]).includes(value);
}

/**
 * 归一化 enabledExtendedRules：缺省/null → []；必须是数组；只接受 shared 契约里的
 * 扩展规则键（重复项去重）。未知条目直接报错，让协议错误尽早暴露。
 */
function normalizeEnabledExtendedRules(value: unknown): ExtendedRuleKey[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error('Invalid vision request: enabledExtendedRules must be an array');
  }
  const out: ExtendedRuleKey[] = [];
  for (const entry of value) {
    if (!isExtendedRuleKey(entry)) {
      throw new Error(
        `Invalid vision request: enabledExtendedRules contains unsupported rule "${String(entry)}"`,
      );
    }
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

/**
 * 校验并归一化消息（帧请求或重置）。
 * - 重置：{ id, kind:'reset', enabledExtendedRules? }，无需 jpeg；
 * - 帧请求：{ id, jpeg, modelProfile?, enabledExtendedRules? }。
 * 接受 Uint8Array / Buffer（结构化克隆后为 Uint8Array）、ArrayBuffer 或任意 ArrayBufferView；
 * 空数据直接报错。modelProfile 缺省 standard；显式传入非法值时返回请求级错误。
 */
function normalizeMessage(raw: unknown): NormalizedVisionWorkerMessage {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid vision request: expected an object with { id, jpeg } or { id, kind: "reset" }');
  }
  const record = raw as {
    id?: unknown;
    kind?: unknown;
    jpeg?: unknown;
    modelProfile?: unknown;
    enabledExtendedRules?: unknown;
  };
  if (typeof record.id !== 'number' || !Number.isFinite(record.id)) {
    throw new Error('Invalid vision request: id must be a finite number');
  }

  if (record.kind === 'reset') {
    const reset: NormalizedVisionWorkerResetRequest = {
      id: record.id,
      kind: 'reset',
      enabledExtendedRules: normalizeEnabledExtendedRules(record.enabledExtendedRules),
    };
    return reset;
  }
  if (record.kind !== undefined) {
    throw new Error('Invalid vision request: kind must be "reset" when provided');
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
  if (record.modelProfile !== undefined && !isModelProfile(record.modelProfile)) {
    throw new Error(
      'Invalid vision request: modelProfile must be one of standard, lite, behavior',
    );
  }
  const request: NormalizedVisionWorkerRequest = {
    id: record.id,
    jpeg: bytes,
    modelProfile: normalizeModelProfile(record.modelProfile),
    enabledExtendedRules: normalizeEnabledExtendedRules(record.enabledExtendedRules),
  };
  return request;
}

function startWorker(port: NonNullable<typeof parentPort>): void {
  const initData: VisionWorkerInitData = (workerData ?? {}) as VisionWorkerInitData;
  const explicitModelDir =
    typeof initData.modelDir === 'string' && initData.modelDir.trim() !== ''
      ? initData.modelDir
      : undefined;
  const startupProfile = normalizeModelProfile(initData.modelProfile);
  const modelDir = resolveModelDir(explicitModelDir, startupProfile);
  const engineReady: Promise<VisionEngine> = VisionEngine.create({
    modelDir,
    modelProfile: startupProfile,
  });

  // 启动即加载（预热）。失败信息保留给每个请求回传；这里额外挂一个 catch，
  // 避免在首个请求到达之前出现未处理的 Promise rejection。
  engineReady.catch((error) => {
    console.error(`[vision-worker] model initialization failed: ${errorMessage(error)}`);
  });
  // 引擎就绪后记录实例：重置消息按 FIFO 排在已处理的帧之后，此时若引擎已就绪即可重置；
  // 若重置是首条消息（引擎仍在加载），此前没有任何帧状态，直接确认即可，无需等待模型。
  let engineInstance: VisionEngine | undefined;
  engineReady.then((engine) => {
    engineInstance = engine;
  }).catch(() => undefined);

  async function handleMessage(raw: unknown): Promise<VisionWorkerResponse> {
    const id = extractId(raw);
    try {
      const message = normalizeMessage(raw);
      if ('kind' in message) {
        // 重置时序状态：不依赖模型加载成功（未成功加载时也没有任何帧状态可留），
        // 始终确认成功，避免主进程因丢失模型而卡在 reset 超时。
        engineInstance?.resetHeuristics(message.enabledExtendedRules);
        return { id: message.id, ok: true };
      }
      let engine: VisionEngine;
      try {
        engine = await engineReady;
      } catch (error) {
        throw new Error(`Vision worker initialization failed: ${errorMessage(error)}`);
      }
      const result = await engine.analyzeJpeg(message.jpeg, message.modelProfile, {
        enabledExtendedRules: message.enabledExtendedRules,
      });
      return { id: message.id, ok: true, result };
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
