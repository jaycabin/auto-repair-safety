/**
 * VisionClient 协议/时序单测（不加载 ONNX 模型）：
 * 用临时目录里的假 worker 验证主进程 ↔ worker 的 v1.2 消息契约：
 * - detect 转发 modelProfile 与 enabledExtendedRules（过滤非法/重复键）；
 * - reset 发送 { id, kind:'reset', enabledExtendedRules? }，worker 以无 result 的 { id, ok:true } 确认；
 * - reset 与 detect 共用 FIFO / 超时 / worker 重建语义；超时的请求本身必须被拒绝（不能悬挂）；
 * - 没有 worker 时 reset 不创建 worker。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VisionClient, normalizeEnabledExtendedRules } from '../src/main/visionClient';
import type { ExtendedRuleKey } from '../src/shared/types';

/**
 * 假 worker（CommonJS）：把收到的消息记录到 modelDir/received.jsonl，并按协议回包。
 * 通过 marker 文件模拟“卡住不确认”：
 * - ignore-detect 存在时，detect 只记录不回包（触发客户端超时）；
 * - ignore-reset 存在时，reset 只记录不回包。
 * 文件存在性在每条消息处理时检查，便于测试在 worker 运行中切换。
 */
const FAKE_WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const dir = workerData.modelDir;
const logFile = path.join(dir, 'received.jsonl');
fs.appendFileSync(logFile, JSON.stringify({ event: 'startup', pid: process.pid, profile: workerData.modelProfile }) + '\\n');
parentPort.on('message', (msg) => {
  const kind = msg && msg.kind === 'reset' ? 'reset' : 'detect';
  const entry = { event: 'message', pid: process.pid, id: msg && msg.id, kind };
  if (kind === 'reset') {
    entry.enabledExtendedRules = msg ? msg.enabledExtendedRules : undefined;
  } else {
    entry.modelProfile = msg ? msg.modelProfile : undefined;
    entry.enabledExtendedRules = msg ? msg.enabledExtendedRules : undefined;
    entry.hasJpeg = !!msg && typeof msg === 'object' && 'jpeg' in msg;
    entry.jpegBytes = msg && msg.jpeg && typeof msg.jpeg.byteLength === 'number' ? msg.jpeg.byteLength : -1;
  }
  fs.appendFileSync(logFile, JSON.stringify(entry) + '\\n');
  if (kind === 'reset') {
    if (fs.existsSync(path.join(dir, 'ignore-reset'))) return;
    parentPort.postMessage({ id: msg.id, ok: true });
    return;
  }
  if (fs.existsSync(path.join(dir, 'ignore-detect'))) return;
  parentPort.postMessage({
    id: msg.id,
    ok: true,
    result: { width: 8, height: 6, detections: [], poses: [], timings: { totalMs: 1 } },
  });
});
`;

interface LogEntry {
  event: 'startup' | 'message';
  pid: number;
  id?: number;
  kind?: 'detect' | 'reset';
  modelProfile?: string;
  enabledExtendedRules?: string[];
  hasJpeg?: boolean;
  jpegBytes?: number;
  profile?: string;
}

const clients: VisionClient[] = [];
const dirs: string[] = [];
let modelDir = '';
let workerFile = '';
let logFile = '';

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'ar-vision-client-'));
  dirs.push(dir);
  modelDir = join(dir, 'models');
  mkdirSync(modelDir, { recursive: true });
  workerFile = join(dir, 'fake-vision-worker.cjs');
  writeFileSync(workerFile, FAKE_WORKER_SOURCE, 'utf8');
  logFile = join(modelDir, 'received.jsonl');
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.dispose();
  // Worker.terminate() 是异步的；留出退出时间，避免 Windows 上清理临时目录时文件仍被占用。
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* ignore */
    }
  }
});

function createClient(): VisionClient {
  const client = new VisionClient(modelDir, workerFile);
  clients.push(client);
  return client;
}

function readLog(): LogEntry[] {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LogEntry);
}

function messageEntries(): LogEntry[] {
  return readLog().filter((entry) => entry.event === 'message');
}

function startupEntries(): LogEntry[] {
  return readLog().filter((entry) => entry.event === 'startup');
}

function jpeg(): Uint8Array {
  return new Uint8Array([1, 2, 3, 4]);
}

describe('VisionClient — v1.2 扩展规则与重置协议', () => {
  it('normalizeEnabledExtendedRules 只保留合法扩展键并去重', () => {
    expect(normalizeEnabledExtendedRules(['fire', 'fire', 'occupancy', 3, null, 'bogus'])).toEqual([
      'fire',
      'occupancy',
    ]);
    expect(normalizeEnabledExtendedRules(undefined)).toEqual([]);
    expect(normalizeEnabledExtendedRules('goggles')).toEqual([]);
    expect(normalizeEnabledExtendedRules(['goggles', 'gloves', 'mask', 'vehicle'])).toEqual([
      'goggles',
      'gloves',
      'mask',
      'vehicle',
    ]);
  });

  it('detect 转发档位与 enabledExtendedRules；reset 两种形态按 FIFO 确认，不额外启动 worker', async () => {
    const client = createClient();
    const first = await client.detect(jpeg(), {
      modelProfile: 'lite',
      enabledExtendedRules: ['goggles', 'occupancy', 'bogus' as ExtendedRuleKey, 'goggles'],
    });
    expect(first).toMatchObject({ width: 8, height: 6 });

    await client.reset(['fire', 'smoke', 'not-a-rule' as ExtendedRuleKey, 'fire']);
    await client.reset();

    // 兼容 v1.1 的 detect(jpeg, modelProfile, timeoutMs) 位置参数
    const second = await client.detect(jpeg(), 'behavior', 5000);
    expect(second).toMatchObject({ width: 8, height: 6 });

    const messages = messageEntries();
    expect(messages.map((entry) => entry.kind)).toEqual(['detect', 'reset', 'reset', 'detect']);
    expect(messages[0]).toMatchObject({
      modelProfile: 'lite',
      enabledExtendedRules: ['goggles', 'occupancy'],
      hasJpeg: true,
      jpegBytes: 4,
    });
    expect(messages[1]).toMatchObject({ kind: 'reset', enabledExtendedRules: ['fire', 'smoke'] });
    expect(messages[2]).toMatchObject({ kind: 'reset' });
    expect(messages[2].enabledExtendedRules).toBeUndefined();
    expect(messages[3]).toMatchObject({
      modelProfile: 'behavior',
      enabledExtendedRules: [],
      jpegBytes: 4,
    });
    // id 递增：所有消息共用同一序号空间
    expect(messages[1].id!).toBeGreaterThan(messages[0].id!);
    expect(messages[2].id!).toBeGreaterThan(messages[1].id!);
    expect(messages[3].id!).toBeGreaterThan(messages[2].id!);
    // 只启动过一个 worker
    expect(startupEntries()).toHaveLength(1);
  });

  it('没有 worker 时 reset 直接返回，不创建/启动 worker', async () => {
    const client = createClient();
    await client.reset();
    await client.reset(['fire']);
    expect(readLog()).toEqual([]);
    expect(startupEntries()).toHaveLength(0);
  });

  it('reset 超时：拒绝该次 reset、回收 worker 并重建，后续 detect 恢复', async () => {
    const client = createClient();
    // 先正常检测一次，确保 worker 已启动并处理消息
    await client.detect(jpeg());
    expect(startupEntries()).toHaveLength(1);

    writeFileSync(join(modelDir, 'ignore-reset'), '1');
    await expect(client.reset([], 300)).rejects.toThrow(/重置超时/);
    rmSync(join(modelDir, 'ignore-reset'), { force: true });

    const after = await client.detect(jpeg());
    expect(after).toMatchObject({ width: 8, height: 6 });
    // 旧 worker 不确认 reset 被回收，后续 detect 由新 worker 处理
    const startups = startupEntries();
    expect(startups.length).toBeGreaterThanOrEqual(2);
    const messages = messageEntries();
    const last = messages[messages.length - 1];
    expect(last.kind).toBe('detect');
    expect(last.pid).toBe(startups[startups.length - 1].pid);
    expect(messages.some((entry) => entry.kind === 'reset')).toBe(true);
  }, 15_000);

  it('detect 超时：拒绝在途请求本身（不悬挂）、回收 worker 并重建，后续 detect 恢复', async () => {
    const client = createClient();
    await client.detect(jpeg());
    expect(startupEntries()).toHaveLength(1);

    writeFileSync(join(modelDir, 'ignore-detect'), '1');
    await expect(client.detect(jpeg(), { timeoutMs: 300 })).rejects.toThrow(/视觉推理超时/);
    rmSync(join(modelDir, 'ignore-detect'), { force: true });

    const after = await client.detect(jpeg());
    expect(after).toMatchObject({ width: 8, height: 6 });
    const startups = startupEntries();
    expect(startups.length).toBeGreaterThanOrEqual(2);
    const messages = messageEntries();
    const last = messages[messages.length - 1];
    expect(last.pid).toBe(startups[startups.length - 1].pid);
  }, 15_000);
});
