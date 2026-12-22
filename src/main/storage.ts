import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type {
  AddSampleResult,
  BackupExportResult,
  BackupImportResult,
  ClearSamplesResult,
  ExportResult,
  RetentionRunResult,
  SampleSummary,
  StorageInfo,
} from '../shared/types';
import { AuditLog } from './audit';
import { AppStore, type BackupBundle, type BackupBundleOptions, type SamplesBundle } from './store';

/**
 * 高层存储服务（#3 留存/备份、#9 样本库）——**不包含 Electron dialog**。
 * 主进程负责：
 *   - 保存对话框 → 传目标路径给 export* / exportSamples；
 *   - 打开对话框 → 传文件路径给 importBackupFromFile，或把读到的文本交给
 *     importBackupFromJson；
 *   - 写操作前的安全锁校验与审计（建议调用 AuditLog.append；本服务不会自动写审计）：
 *       retention -> 'retention_run'
 *       backup export -> 'backup_exported'
 *       backup import -> 'backup_imported'
 *       add sample -> 'sample_added'
 *       export samples -> 'samples_exported'
 *       clear samples -> 'samples_cleared'
 *       batch review -> 'events_reviewed_batch' / 'event_reviewed'
 *
 * 设计：
 *   - 所有文件路径由调用方提供/返回；不读取/写入 security.json、audit.jsonl
 *     （备份仅含 store 数据）；样本库独立于留存清理。
 *   - 导出先写临时文件再 rename，避免半截文件。
 *   - 导入的校验与原子替换全部由 AppStore.importBackupBundle 完成：失败时
 *     现有 config/events/snapshots/clips（以及已存在的 samples）保持不变。
 */

export interface StorageServiceOptions {
  /** 复用主进程的 AuditLog（仅用于 storageInfo.auditBytes）；不传则使用 <dataDir>/audit.jsonl */
  auditLog?: AuditLog;
  audit?: AuditLog;
  now?: () => number;
}

export interface RetentionRunOptions {
  /**
   * 缺省/true：立即清理（“立即清理”按钮、手动操作；即使 retention.enabled=false 也执行）。
   * false：仅当配置中 retention.enabled=true 时执行（自动清理/定时任务用）。
   */
  force?: boolean;
  now?: number;
  days?: number;
  maxStorageMb?: number;
  maxBytes?: number;
}

export interface BackupExportOptions {
  /** 是否把样本库一并打入备份（默认 false；样本库另有独立导出） */
  includeSamples?: boolean;
  now?: number;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** 写入临时文件后 rename 到目标路径；失败时清理临时文件并抛出。 */
function writeFileAtomic(targetPath: string, content: string): string {
  const target = resolve(targetPath);
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, content, 'utf8');
  try {
    renameSync(tmp, target);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw error;
  }
  return target;
}

export class StorageService {
  readonly store: AppStore;
  readonly auditLog: AuditLog;
  private readonly nowFn: () => number;

  constructor(store: AppStore, options: StorageServiceOptions = {}) {
    this.store = store;
    this.auditLog = options.auditLog ?? options.audit ?? new AuditLog(store.dataDir);
    this.nowFn = options.now ?? (() => Date.now());
  }

  /* ----------------------------- 占用统计 ----------------------------- */

  /** 存储占用；auditBytes 自动取当前审计文件大小。 */
  getStorageInfo(): StorageInfo {
    return this.store.storageInfo(this.auditLog.sizeBytes());
  }

  /* ----------------------------- 留存清理 ----------------------------- */

  /**
   * 按配置执行留存清理；返回删除统计与剩余事件数。
   * 不删除 samples/、security.json、audit.jsonl。
   * `force=false` 且 retention.enabled=false 时为空操作（仍返回 ranAt / remainingEvents）。
   */
  runRetention(options: RetentionRunOptions = {}): RetentionRunResult {
    const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : this.nowFn();
    const config = this.store.loadConfig();
    const force = options.force !== false;
    if (!force && config.retention.enabled !== true) {
      return {
        removedEvents: 0,
        removedSnapshots: 0,
        removedClips: 0,
        freedBytes: 0,
        remainingEvents: this.store.listEvents().length,
        ranAt: now,
      };
    }
    return this.store.applyRetention({
      days: options.days ?? config.retention.days,
      maxStorageMb: options.maxStorageMb ?? config.retention.maxStorageMb,
      ...(options.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
      now,
    });
  }

  /**
   * 自动清理入口（供主进程定时器/启动时调用）：仅在 retention.enabled=true 时执行。
   * 与“立即清理”区分：立即清理用 runRetention()（默认 force=true）。
   */
  runAutoRetention(now?: number): RetentionRunResult {
    return this.runRetention({ force: false, ...(now !== undefined ? { now } : {}) });
  }

  /* ----------------------------- 备份导出 / 导入 ----------------------------- */

  /** 生成备份 JSON 文本（不落盘）：config/events/snapshots/clips（可选 samples）；不含 PIN/审计。 */
  exportBackupJson(options: BackupExportOptions = {}): string {
    const bundle = this.store.buildBackupBundle({
      includeSamples: options.includeSamples === true,
      now: typeof options.now === 'number' ? options.now : this.nowFn(),
    });
    return `${JSON.stringify(bundle, null, 2)}\n`;
  }

  /**
   * 导出备份到指定文件（调用方用 dialog 选好路径后传入）。
   * 返回保存结果与事件/快照/片段数量、JSON 字节数。
   */
  exportBackup(targetPath: string, options: BackupExportOptions = {}): BackupExportResult {
    try {
      if (typeof targetPath !== 'string' || !targetPath.trim()) return { saved: false, error: '未指定备份文件路径' };
      const bundle = this.store.buildBackupBundle({
        includeSamples: options.includeSamples === true,
        now: typeof options.now === 'number' ? options.now : this.nowFn(),
      });
      const json = `${JSON.stringify(bundle, null, 2)}\n`;
      const savedPath = writeFileAtomic(targetPath, json);
      return {
        saved: true,
        path: savedPath,
        events: bundle.events.length,
        snapshots: Object.keys(bundle.snapshots).length,
        clips: Object.keys(bundle.clips).length,
        bytes: Buffer.byteLength(json, 'utf8'),
      };
    } catch (error) {
      return { saved: false, error: errorMessage(error, '导出备份失败') };
    }
  }

  /** 解析 JSON 文本并导入；格式/内容错误返回 imported:false，不抛异常。 */
  importBackupFromJson(json: string): BackupImportResult {
    if (typeof json !== 'string' || !json.trim()) return { imported: false, error: '备份内容为空' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return { imported: false, error: '备份文件不是有效的 JSON' };
    }
    return this.store.importBackupBundle(parsed);
  }

  /** 读取备份文件并导入（调用方用 dialog 选好文件后传入）。 */
  importBackupFromFile(filePath: string): BackupImportResult {
    try {
      if (typeof filePath !== 'string' || !filePath.trim()) return { imported: false, error: '未指定备份文件路径' };
      const target = resolve(filePath);
      if (!existsSync(target)) return { imported: false, error: '备份文件不存在' };
      const text = readFileSync(target, 'utf8');
      return this.importBackupFromJson(text);
    } catch (error) {
      return { imported: false, error: errorMessage(error, '读取备份文件失败') };
    }
  }

  /** importBackupFromFile 的短别名。 */
  importBackup(filePath: string): BackupImportResult {
    return this.importBackupFromFile(filePath);
  }

  /* ----------------------------- 样本库 ----------------------------- */

  getSampleSummary(): SampleSummary {
    return this.store.sampleSummary();
  }

  addSample(eventId: string, note?: string, actor?: string): AddSampleResult {
    return this.store.addSample(eventId, note, actor);
  }

  clearSamples(): ClearSamplesResult {
    return this.store.clearSamples();
  }

  /** 生成样本库导出 JSON 文本（meta + 快照/片段 base64）。 */
  exportSamplesJson(now?: number): string {
    const bundle: SamplesBundle = this.store.buildSamplesBundle(typeof now === 'number' ? now : this.nowFn());
    return `${JSON.stringify(bundle, null, 2)}\n`;
  }

  /** 导出样本库到指定文件；返回 ExportResult（成功时含 path，失败含 error）。 */
  exportSamples(targetPath: string, now?: number): ExportResult {
    try {
      if (typeof targetPath !== 'string' || !targetPath.trim()) return { saved: false, error: '未指定样本库导出路径' };
      const bundle = this.store.buildSamplesBundle(typeof now === 'number' ? now : this.nowFn());
      const json = `${JSON.stringify(bundle, null, 2)}\n`;
      const savedPath = writeFileAtomic(targetPath, json);
      return { saved: true, path: savedPath };
    } catch (error) {
      return { saved: false, error: errorMessage(error, '导出样本库失败') };
    }
  }

  /** exportMisreportSamples 语义的别名（与 preload API 名称对齐）。 */
  exportMisreportSamples(targetPath: string): ExportResult {
    return this.exportSamples(targetPath);
  }

  /** 导出包含样本库的完整备份（includeSamples=true），返回保存结果。 */
  exportFullBackup(targetPath: string, options: Omit<BackupExportOptions, 'includeSamples'> = {}): BackupExportResult {
    return this.exportBackup(targetPath, { ...options, includeSamples: true });
  }
}

// 仅用于类型导出的再导出，方便主进程/测试引用而不必深挖 store.ts
export type { BackupBundle, BackupBundleOptions };
