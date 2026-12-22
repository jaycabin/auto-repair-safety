import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelProfile, VisionFrameResult, VisionWorkerResponse } from '../shared/types';
import { normalizeModelProfile } from '../vision/profiles';
import type { VisionWorkerRequestWithProfile } from '../vision/workerProtocol';

interface PendingRequest {
  resolve: (result: VisionFrameResult) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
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

  async detect(
    jpeg: Uint8Array,
    modelProfile: ModelProfile = 'standard',
    timeoutMs = 90000,
  ): Promise<VisionFrameResult> {
    if (this.disposed) throw new Error('视觉服务已关闭');
    // 先检查模型目录，再创建 worker，避免目录暂不可用时生成一个必然失败的 worker
    if (!existsSync(this.modelDir)) {
      throw new Error(`模型目录不存在: ${this.modelDir}`);
    }
    const profile = normalizeModelProfile(modelProfile);
    const worker = this.ensureWorker(profile);
    const id = this.nextId++;
    return await new Promise<VisionFrameResult>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        // 超时时回收卡住的 worker；后续请求会自动重建。
        this.dropWorker(worker, new Error('视觉推理超时，请检查模型性能或降低分析帧率'));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
      try {
        const request: VisionWorkerRequestWithProfile = { id, jpeg, modelProfile: profile };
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
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timeout);
      if (message.ok && message.result) {
        pending.resolve(message.result);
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
