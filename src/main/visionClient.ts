import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ExtendedRuleKey,
  ModelProfile,
  VisionFrameResult,
  VisionWorkerResetRequest,
  VisionWorkerResponse,
} from '../shared/types';
import { EXTENDED_RULE_KEYS } from '../shared/defaults';
import { normalizeModelProfile } from '../vision/profiles';
import type { VisionWorkerRequestWithProfile } from '../vision/workerProtocol';

/** 可带扩展规则/档位的检测参数（兼容旧的 detect(jpeg, modelProfile, timeoutMs) 位置参数）。 */
export interface VisionDetectOptions {
  /** 检测模型档位；缺省 standard。 */
  modelProfile?: ModelProfile;
  /** 当前启用的扩展规则（仅扩展键；未知/重复项会被过滤）；缺省 []。 */
  enabledExtendedRules?: readonly ExtendedRuleKey[];
  /** 单次检测超时（毫秒）；缺省 90000。 */
  timeoutMs?: number;
}

type PendingRequest =
  | {
      kind: 'detect';
      resolve: (result: VisionFrameResult) => void;
      reject: (error: Error) => void;
      timeout: NodeJS.Timeout;
    }
  | {
      kind: 'reset';
      resolve: () => void;
      reject: (error: Error) => void;
      timeout: NodeJS.Timeout;
    };

const EXTENDED_RULE_SET = new Set<string>(EXTENDED_RULE_KEYS);
const DEFAULT_DETECT_TIMEOUT_MS = 90_000;
const DEFAULT_RESET_TIMEOUT_MS = 90_000;

/** 只保留合法的扩展规则键并去重；非数组/非法值一律忽略（主进程侧已过滤，这里再兜底）。 */
export function normalizeEnabledExtendedRules(input: unknown): ExtendedRuleKey[] {
  if (!Array.isArray(input)) return [];
  const result: ExtendedRuleKey[] = [];
  for (const item of input) {
    if (typeof item !== 'string' || !EXTENDED_RULE_SET.has(item)) continue;
    const key = item as ExtendedRuleKey;
    if (!result.includes(key)) result.push(key);
  }
  return result;
}

function normalizeTimeoutMs(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** 将底层加载错误翻译成用户可执行的中文提示。 */
function friendlyVisionError(raw: string): Error {
  if (/MSVCP140|VCRUNTIME140|vcruntime140|DLL load failed|specified module could not be found|找不到指定的模块/i.test(raw)) {
    return new Error(
      '本地检测组件加载失败：目标电脑可能缺少 Microsoft Visual C++ 2015–2022 运行库（VCRUNTIME140/MSVCP140）。请先安装 release/vc_redist.x64.exe，然后重启应用。',
    );
  }
  if (/initialization failed/i.test(raw)) {
    return new Error(`检测模型初始化失败：${raw.replace(/^Vision worker initialization failed:\s*/i, '')}`);
  }
  return new Error(raw);
}

/**
 * 与视觉 worker 的通信客户端：单 worker、请求队列、超时/崩溃/初始化失败后可自动重建。
 * 支持模型档位：`detect(jpeg, modelProfile)`；缺省 standard。首次创建 worker 时把档位作为
 * workerData.modelProfile 传入用于启动加载；之后每次请求都在消息里带档位，worker 按需懒加载。
 *
 * v1.2 扩展：
 * - detect 可携带 enabledExtendedRules（启用的扩展规则列表），worker 据此运行启发式扩展检测；
 * - reset() 发送 `{ id, kind:'reset', enabledExtendedRules? }` 重置 worker 的时序启发式状态，
 *   worker 以 `{ id, ok:true }`（无 result）确认；reset 与 detect 共用 FIFO 请求/超时/重建逻辑。
 */
export class VisionClient {
  private worker: Worker | null = null;
  private pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private disposed = false;
  private readonly workerPath: string;

  constructor(
    private readonly modelDir: string,
    workerPath?: string,
  ) {
    this.workerPath = workerPath ?? join(__dirname, 'vision-worker.cjs');
  }

  /**
   * 检测一帧。兼容旧调用：
   *   detect(jpeg, modelProfile?, timeoutMs?)
   * 以及新调用：
   *   detect(jpeg, { modelProfile?, enabledExtendedRules?, timeoutMs? })
   */
  async detect(
    jpeg: Uint8Array,
    profileOrOptions: ModelProfile | VisionDetectOptions = 'standard',
    legacyTimeoutMs = DEFAULT_DETECT_TIMEOUT_MS,
  ): Promise<VisionFrameResult> {
    if (this.disposed) throw new Error('视觉服务已关闭');
    const options: VisionDetectOptions =
      typeof profileOrOptions === 'string'
        ? { modelProfile: profileOrOptions, timeoutMs: legacyTimeoutMs }
        : (profileOrOptions ?? {});
    // 先检查模型目录，再创建 worker，避免目录暂不可用时生成一个必然失败的 worker
    if (!existsSync(this.modelDir)) {
      throw new Error(`模型目录不存在: ${this.modelDir}`);
    }
    const profile = normalizeModelProfile(options.modelProfile);
    const timeoutMs = normalizeTimeoutMs(options.timeoutMs, DEFAULT_DETECT_TIMEOUT_MS);
    const enabledExtendedRules = normalizeEnabledExtendedRules(options.enabledExtendedRules);
    const worker = this.ensureWorker(profile);
    const id = this.nextId++;
    return await new Promise<VisionFrameResult>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const pending = this.pending.get(id);
        if (!pending || !this.pending.delete(id)) return;
        clearTimeout(pending.timeout);
        const error = new Error('视觉推理超时，请检查模型性能或降低分析帧率');
        // 超时应让当前请求失败并回收卡住的 worker；后续请求会自动重建。
        pending.reject(error);
        this.dropWorker(worker, error);
      }, timeoutMs);
      this.pending.set(id, {
        kind: 'detect',
        resolve,
        reject,
        timeout,
      });
      try {
        const request: VisionWorkerRequestWithProfile = {
          id,
          jpeg,
          modelProfile: profile,
          enabledExtendedRules,
        };
        worker.postMessage(request);
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /**
   * 重置 worker 的时序启发式状态。没有 worker 时直接返回（没有需要重置的状态，也不因此启动模型）。
   * 缺省/空列表 = 重置全部；非空列表 = 仅重置列出的扩展规则。
   * worker 以 `{ id, ok:true }` 确认；超时会重建 worker 并使该次 reset 失败。
   */
  async reset(
    enabledExtendedRules?: readonly ExtendedRuleKey[],
    timeoutMs = DEFAULT_RESET_TIMEOUT_MS,
  ): Promise<void> {
    if (this.disposed) throw new Error('视觉服务已关闭');
    const worker = this.worker;
    if (!worker) return;
    const rules = normalizeEnabledExtendedRules(enabledExtendedRules);
    const effectiveTimeout = normalizeTimeoutMs(timeoutMs, DEFAULT_RESET_TIMEOUT_MS);
    const id = this.nextId++;
    return await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const pending = this.pending.get(id);
        if (!pending || !this.pending.delete(id)) return;
        clearTimeout(pending.timeout);
        const error = new Error('视觉会话重置超时，已重建检测进程');
        pending.reject(error);
        this.dropWorker(worker, error);
      }, effectiveTimeout);
      this.pending.set(id, { kind: 'reset', resolve, reject, timeout });
      try {
        const request: VisionWorkerResetRequest =
          rules.length > 0 ? { id, kind: 'reset', enabledExtendedRules: rules } : { id, kind: 'reset' };
        worker.postMessage(request);
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    this.failPending(new Error('视觉服务已关闭'));
    if (this.worker) {
      const worker = this.worker;
      this.worker = null;
      void worker.terminate();
    }
  }

  private ensureWorker(modelProfile: ModelProfile): Worker {
    if (this.worker) return this.worker;
    if (!existsSync(this.workerPath)) {
      throw new Error(`视觉 worker 不存在: ${this.workerPath}`);
    }
    const worker = new Worker(this.workerPath, {
      workerData: { modelDir: this.modelDir, modelProfile },
    });
    worker.on('message', (message: VisionWorkerResponse) => {
      if (!message || typeof message !== 'object' || typeof message.id !== 'number') return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timeout);
      if (message.ok) {
        if (pending.kind === 'reset') {
          // 重置请求的确认不带 result；即使 worker 将来附带 result 也忽略。
          pending.resolve();
          return;
        }
        if (message.result) {
          pending.resolve(message.result);
          return;
        }
        pending.reject(new Error('视觉服务返回空结果'));
        return;
      }
      const rawMessage = message.error || '视觉推理失败';
      const error = friendlyVisionError(rawMessage);
      // 模型初始化失败是“粘性”的：worker 的 engineReady 不会重试。回收 worker，
      // 下一次请求时重新创建并加载模型（例如杀毒软件短暂占用 DLL 后恢复）。
      if (/initialization failed/i.test(rawMessage)) {
        this.dropWorker(worker, error);
      } else {
        pending.reject(error);
      }
    });
    worker.on('error', (error) => {
      console.error('[vision] worker error:', error);
      if (this.worker === worker) {
        this.worker = null;
        const friendly = friendlyVisionError(error.message);
        this.failPending(friendly.message.startsWith('本地检测组件加载失败') ? friendly : new Error(`视觉服务异常: ${error.message}`));
      }
    });
    worker.on('exit', (code) => {
      if (this.worker === worker) {
        this.worker = null;
        if (!this.disposed && code !== 0) {
          console.error(`[vision] worker exited with code ${code}`);
        }
        this.failPending(new Error('视觉服务已退出，请重试'));
      } else if (!this.disposed && code !== 0) {
        console.warn(`[vision] old worker exited with code ${code}`);
      }
    });
    this.worker = worker;
    return worker;
  }

  /** 仅当 worker 仍是当前实例时才清空并终止它，避免旧实例影响新实例的请求。 */
  private dropWorker(worker: Worker, error: Error): void {
    if (this.worker === worker) {
      this.worker = null;
      this.failPending(error);
    }
    try {
      void worker.terminate();
    } catch {
      /* ignore */
    }
  }

  private failPending(error: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timeout);
      p.reject(error);
    }
    this.pending.clear();
  }
}
