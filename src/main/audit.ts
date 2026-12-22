import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { AuditRecord } from '../shared/types';

/**
 * 审计日志（#11）：append-only JSONL，位于 `<dataDir>/audit.jsonl`。
 *
 * - 每行一条 AuditRecord：id / at / actor / action / detail
 * - 追加写（O_APPEND），不重写历史；读取时按新→旧返回最近 N 条
 * - 不记录 PIN、密码哈希、备份原文等敏感内容（调用方负责 detail 脱敏）
 * - 损坏行会被跳过，不影响其它记录
 * - 不依赖 Electron，可在单测中直接使用
 */

export const AUDIT_FILE_NAME = 'audit.jsonl';
export const DEFAULT_AUDIT_LIMIT = 100;
export const MAX_AUDIT_LIMIT = 500;
export const DEFAULT_ACTOR = '操作员';
export const MAX_ACTOR_LENGTH = 60;
export const MAX_ACTION_LENGTH = 80;
export const MAX_DETAIL_LENGTH = 1000;

export function normalizeActor(actor: unknown, fallback = DEFAULT_ACTOR): string {
  const text = typeof actor === 'string' ? actor.trim() : '';
  if (!text) return fallback;
  return text.slice(0, MAX_ACTOR_LENGTH);
}

function normalizeAction(action: unknown): string {
  const text = typeof action === 'string' ? action.trim() : '';
  return (text || 'unknown').slice(0, MAX_ACTION_LENGTH);
}

function normalizeDetail(detail: unknown): string | undefined {
  if (typeof detail !== 'string') return undefined;
  const text = detail.trim();
  if (!text) return undefined;
  return text.slice(0, MAX_DETAIL_LENGTH);
}

function clampLimit(limit: unknown): number {
  const value = Math.trunc(Number(limit));
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_AUDIT_LIMIT;
  return Math.min(MAX_AUDIT_LIMIT, Math.max(1, value));
}

function isValidRecord(value: unknown): value is AuditRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<AuditRecord>;
  return (
    typeof record.id === 'string' &&
    record.id.length > 0 &&
    typeof record.at === 'number' &&
    Number.isFinite(record.at) &&
    typeof record.actor === 'string' &&
    typeof record.action === 'string' &&
    record.action.length > 0 &&
    (record.detail === undefined || typeof record.detail === 'string')
  );
}

export interface AuditLogOptions {
  /** 自定义文件名（默认 audit.jsonl，位于 dataDir 下） */
  fileName?: string;
}

export class AuditLog {
  readonly dataDir: string;
  /** 审计日志完整路径（默认 `<dataDir>/audit.jsonl`） */
  readonly filePath: string;

  constructor(dataDir: string, options: AuditLogOptions = {}) {
    this.dataDir = resolve(dataDir);
    this.filePath = join(this.dataDir, options.fileName || AUDIT_FILE_NAME);
  }

  /**
   * 追加一条审计记录。actor 为空时回退为“操作员”。
   * 写入失败会抛出异常（由调用方决定是否忽略；安全服务内部会兜底）。
   */
  append(actor: string, action: string, detail?: string): AuditRecord {
    mkdirSync(this.dataDir, { recursive: true });
    const record: AuditRecord = {
      id: `aud-${randomUUID()}`,
      at: Date.now(),
      actor: normalizeActor(actor),
      action: normalizeAction(action),
      ...(normalizeDetail(detail) !== undefined ? { detail: normalizeDetail(detail) } : {}),
    };
    appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
    return record;
  }

  /** 读取最近 limit 条（新→旧）；默认 100，最多 500。损坏行会被跳过。 */
  list(limit = DEFAULT_AUDIT_LIMIT): AuditRecord[] {
    if (!existsSync(this.filePath)) return [];
    let text: string;
    try {
      text = readFileSync(this.filePath, 'utf8');
    } catch (error) {
      console.warn('[audit] 读取审计日志失败:', error);
      return [];
    }
    const records: AuditRecord[] = [];
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (isValidRecord(parsed)) records.push(parsed);
      } catch {
        /* 跳过损坏行，保留其它记录 */
      }
    }
    records.reverse();
    return records.slice(0, clampLimit(limit));
  }

  /** 与 list 相同（语义化别名），返回最近 N 条且新→旧。 */
  readRecent(limit = DEFAULT_AUDIT_LIMIT): AuditRecord[] {
    return this.list(limit);
  }

  /** 审计文件字节数；文件不存在时为 0。 */
  sizeBytes(): number {
    try {
      return existsSync(this.filePath) ? statSync(this.filePath).size : 0;
    } catch {
      return 0;
    }
  }

  /** 审计文件是否存在（便于测试/诊断）。 */
  exists(): boolean {
    return existsSync(this.filePath);
  }
}
