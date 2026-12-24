import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import type {
  AddSampleResult,
  AppConfig,
  BackupImportResult,
  ClearSamplesResult,
  EventRecord,
  EventReviewBatchResult,
  EventReviewChange,
  ReviewStatus,
  RetentionRunResult,
  SampleSummary,
  StorageInfo,
} from '../shared/types';
import { APP_VERSION, normalizeConfig, RULE_KEYS, SCENE_RULE_KEYS } from '../shared/defaults';

/**
 * 本地持久化（#3 留存/备份、#9 误报样本库）：
 *
 *   <dataDir>/config.json
 *   <dataDir>/events.json
 *   <dataDir>/snapshots/<eventId>.jpg
 *   <dataDir>/clips/<eventId>.webm
 *   <dataDir>/samples/<eventId>/{meta.json,snapshot.jpg,clip.webm}
 *
 * 不依赖 Electron，便于单元测试与后续复用。安全文件/审计文件由
 * security.ts / audit.ts 管理；备份只包含 config/events/snapshots/clips
 * （可选 samples），**绝不包含 security.json 与 audit.jsonl**。
 * 样本库不会被留存清理删除。
 */

export const BACKUP_FORMAT = 'autorepairguard-backup';
export const BACKUP_VERSION = 2;
export const SAMPLES_FORMAT = 'autorepairguard-samples';
export const SAMPLES_VERSION = 2;
export const SAMPLE_META_VERSION = 1;
export const DAY_MS = 24 * 60 * 60 * 1000;

const SAFE_MEDIA_NAME = /^[A-Za-z0-9._-]+$/;
const RULE_KEY_SET = new Set<string>(RULE_KEYS);
/** 场景级规则（occupancy/fire/smoke）：事件不携带 trackId。 */
const SCENE_RULE_SET = new Set<string>(SCENE_RULE_KEYS);
const REVIEW_STATUSES: ReviewStatus[] = ['open', 'confirmed', 'false_positive'];
const SEVERITIES = ['high', 'medium', 'low'];
const SAMPLE_SNAPSHOT_FILE = 'snapshot.jpg';
const SAMPLE_CLIP_FILE = 'clip.webm';

export interface RetentionOptions {
  /** 保留天数；缺省取当前配置的 retention.days */
  days?: number;
  /** 存储上限（MB）；缺省取当前配置的 retention.maxStorageMb */
  maxStorageMb?: number;
  /** 精确容量上限（字节），优先于 maxStorageMb */
  maxBytes?: number;
  /** 可注入的“当前时间”（测试用），默认 Date.now() */
  now?: number;
}

export interface SampleMeta {
  version: number;
  eventId: string;
  createdAt: number;
  note?: string;
  actor?: string;
  event: EventRecord;
  files: {
    snapshot?: string;
    clip?: string;
  };
}

export interface SampleBundleEntry {
  meta: SampleMeta;
  snapshotBase64?: string;
  clipBase64?: string;
}

export interface SamplesBundle {
  format: typeof SAMPLES_FORMAT;
  version: typeof SAMPLES_VERSION;
  exportedAt: number;
  samples: SampleBundleEntry[];
}

export interface BackupBundle {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exportedAt: number;
  appVersion: string;
  config: AppConfig;
  events: EventRecord[];
  /** 文件名（安全 basename）→ 原始字节的 base64，不含 data: 前缀 */
  snapshots: Record<string, string>;
  clips: Record<string, string>;
  /** 仅在导出时指定 includeSamples 才存在；缺省导入时不动现有样本库 */
  samples?: SampleBundleEntry[];
}

export interface BackupBundleOptions {
  /** 是否把误报样本库一起打包（默认 false；样本库另有独立导出） */
  includeSamples?: boolean;
  now?: number;
}

interface ParsedSample {
  eventId: string;
  meta: SampleMeta;
  snapshot?: Buffer;
  clip?: Buffer;
}

interface ParsedBackup {
  config: AppConfig;
  events: EventRecord[];
  snapshots: Map<string, Buffer>;
  clips: Map<string, Buffer>;
  samples: ParsedSample[] | null;
}

/* ------------------------------------------------------------------ */
/* 基础工具 / 校验                                                     */
/* ------------------------------------------------------------------ */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isSafeMediaName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 120 &&
    name !== '.' &&
    name !== '..' &&
    !name.startsWith('.') &&
    SAFE_MEDIA_NAME.test(name)
  );
}

function sanitizeText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function optionalText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value ? value.slice(0, max) : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function isSceneRule(type: EventRecord['type']): boolean {
  return SCENE_RULE_SET.has(type);
}

function shortHash(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 8);
}

function eventFileStem(eventId: string): string {
  return eventId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'event';
}

function sampleDirBase(eventId: string): string {
  return eventId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'sample';
}

function isReviewStatus(value: unknown): value is ReviewStatus {
  return typeof value === 'string' && (REVIEW_STATUSES as string[]).includes(value);
}

function decodeBase64Strict(value: unknown): Buffer | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0) return Buffer.alloc(0);
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const buffer = Buffer.from(value, 'base64');
  // 严格校验：非规范编码（尾部多余比特）会被拒绝，避免“看似合法”的损坏数据。
  if (buffer.toString('base64') !== value) return null;
  return buffer;
}

function parseMediaMap(input: unknown, label: string): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  if (input === undefined) return result;
  if (!isPlainObject(input)) throw new Error(`备份中的${label}列表格式不正确`);
  for (const [name, value] of Object.entries(input)) {
    if (!isSafeMediaName(name)) throw new Error(`备份中的${label}文件名不合法：${String(name).slice(0, 80)}`);
    if (typeof value !== 'string') throw new Error(`备份中的${label}内容格式不正确：${name}`);
    const buffer = decodeBase64Strict(value);
    if (!buffer) throw new Error(`备份中的${label}内容不是有效的 base64：${name}`);
    result.set(name, buffer);
  }
  return result;
}

/**
 * 校验并规范化一条导入事件。
 * @param snapshots 主备份的快照字节表；requireMedia=true 时事件引用的媒体必须存在
 * @param clips     主备份的片段字节表
 * @param requireMedia 主事件列表用 true；样本 meta 内的历史事件用 false（丢弃媒体引用）
 * @param index 仅用于错误信息
 */
function sanitizeImportedEvent(
  raw: unknown,
  index: number,
  snapshots: Map<string, Buffer> | null,
  clips: Map<string, Buffer> | null,
  requireMedia: boolean,
): EventRecord {
  const prefix = `备份中的第 ${index + 1} 条事件`;
  if (!isPlainObject(raw)) throw new Error(`${prefix}格式不正确`);
  const id = raw.id;
  if (typeof id !== 'string' || !id.trim() || id.length > 200) throw new Error(`${prefix}缺少有效 ID`);
  const type = raw.type;
  if (typeof type !== 'string' || !RULE_KEY_SET.has(type)) throw new Error(`${prefix}的规则类型无效`);
  const severity = raw.severity;
  if (typeof severity !== 'string' || !SEVERITIES.includes(severity)) throw new Error(`${prefix}的严重级别无效`);
  const triggeredAt = finiteNumber(raw.triggeredAt);
  if (triggeredAt === undefined) throw new Error(`${prefix}缺少有效触发时间`);
  let reviewStatus: ReviewStatus;
  if (raw.reviewStatus === undefined) reviewStatus = 'open';
  else if (isReviewStatus(raw.reviewStatus)) reviewStatus = raw.reviewStatus;
  else throw new Error(`${prefix}的复核状态无效`);

  const snapshotFile = sanitizeEventMediaRef(raw.snapshotFile, snapshots, `${prefix}引用的快照`, requireMedia);
  const clipFile = sanitizeEventMediaRef(raw.clipFile, clips, `${prefix}引用的片段`, requireMedia);

  const event: EventRecord = {
    id,
    type: type as EventRecord['type'],
    severity: severity as EventRecord['severity'],
    cameraId: sanitizeText(raw.cameraId, 120),
    cameraName: sanitizeText(raw.cameraName, 120),
    startedAt: finiteNumber(raw.startedAt) ?? triggeredAt,
    triggeredAt,
    title: sanitizeText(raw.title, 200),
    message: sanitizeText(raw.message, 500),
    reviewStatus,
  };
  // trackId 可选：场景级事件（occupancy/fire/smoke）不携带；人员事件仅在备份给出有限数值时写入，
  // 缺失时保持省略，不再回落为 0（0 不是合法轨迹，且会破坏“场景事件不带 trackId”的约定）。
  const trackId = finiteNumber(raw.trackId);
  if (!isSceneRule(event.type) && trackId !== undefined) event.trackId = trackId;
  const endedAt = finiteNumber(raw.endedAt);
  if (endedAt !== undefined) event.endedAt = endedAt;
  const detail = optionalText(raw.detail, 2000);
  if (detail !== undefined) event.detail = detail;
  if (isPlainObject(raw.meta)) event.meta = raw.meta as EventRecord['meta'];
  const reviewNote = optionalText(raw.reviewNote, 500);
  if (reviewNote !== undefined) event.reviewNote = reviewNote;
  const reviewedAt = finiteNumber(raw.reviewedAt);
  if (reviewedAt !== undefined) event.reviewedAt = reviewedAt;
  const reviewedBy = optionalText(raw.reviewedBy, 60);
  if (reviewedBy !== undefined) event.reviewedBy = reviewedBy;
  if (snapshotFile !== undefined) event.snapshotFile = snapshotFile;
  if (clipFile !== undefined) {
    event.clipFile = clipFile;
    event.clipReady = raw.clipReady === false ? false : true;
  }
  const clipDurationMs = finiteNumber(raw.clipDurationMs);
  if (clipDurationMs !== undefined && clipDurationMs >= 0) event.clipDurationMs = clipDurationMs;
  const sampleSavedAt = finiteNumber(raw.sampleSavedAt);
  if (sampleSavedAt !== undefined) event.sampleSavedAt = sampleSavedAt;
  return event;
}

function sanitizeEventMediaRef(
  value: unknown,
  media: Map<string, Buffer> | null,
  label: string,
  requireMedia: boolean,
): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (!isSafeMediaName(value)) {
    if (requireMedia) throw new Error(`${label}文件名不合法`);
    return undefined;
  }
  if (!media) {
    if (requireMedia) throw new Error(`${label}缺失：${value}`);
    return undefined;
  }
  if (!media.has(value)) {
    if (requireMedia) throw new Error(`${label}缺失：${value}`);
    return undefined;
  }
  return value;
}

function parseBackupInput(input: unknown): ParsedBackup {
  if (!isPlainObject(input)) throw new Error('备份文件格式不正确');
  if (input.format !== BACKUP_FORMAT) throw new Error('备份文件格式不正确');
  if (input.version !== BACKUP_VERSION) throw new Error(`不支持的备份版本：${String(input.version ?? '未知')}`);
  if (!isPlainObject(input.config)) throw new Error('备份缺少有效的配置');
  const config = normalizeConfig(input.config);
  if (!Array.isArray(input.events)) throw new Error('备份缺少事件列表');
  const snapshots = parseMediaMap(input.snapshots, '快照');
  const clips = parseMediaMap(input.clips, '片段');

  const events: EventRecord[] = [];
  const ids = new Set<string>();
  input.events.forEach((rawEvent, index) => {
    const event = sanitizeImportedEvent(rawEvent, index, snapshots, clips, true);
    if (ids.has(event.id)) throw new Error(`备份中存在重复的事件 ID：${event.id}`);
    ids.add(event.id);
    events.push(event);
  });

  let samples: ParsedSample[] | null = null;
  if (input.samples !== undefined) {
    if (!Array.isArray(input.samples)) throw new Error('备份中的样本列表格式不正确');
    const parsedSamples: ParsedSample[] = [];
    const seenEventIds = new Set<string>();
    input.samples.forEach((rawSample, index) => {
      if (!isPlainObject(rawSample) || !isPlainObject(rawSample.meta)) {
        throw new Error(`备份中的第 ${index + 1} 个样本格式不正确`);
      }
      const metaRaw = rawSample.meta;
      const eventId = metaRaw.eventId;
      if (typeof eventId !== 'string' || !eventId.trim() || eventId.length > 200) {
        throw new Error(`备份中的第 ${index + 1} 个样本缺少有效事件 ID`);
      }
      if (seenEventIds.has(eventId)) throw new Error(`备份中存在重复的样本：${eventId}`);
      seenEventIds.add(eventId);
      const createdAt = finiteNumber(metaRaw.createdAt);
      if (createdAt === undefined) throw new Error(`备份中的样本 ${eventId} 缺少创建时间`);
      if (!isPlainObject(metaRaw.event)) throw new Error(`备份中的样本 ${eventId} 缺少事件元数据`);
      const sampleEvent = sanitizeImportedEvent(metaRaw.event, index, null, null, false);
      if (sampleEvent.id !== eventId) throw new Error(`备份中的样本 ${eventId} 与事件元数据 ID 不一致`);

      let snapshot: Buffer | undefined;
      if (rawSample.snapshotBase64 !== undefined) {
        const decoded = decodeBase64Strict(rawSample.snapshotBase64);
        if (!decoded) throw new Error(`备份中的样本 ${eventId} 的快照不是有效的 base64`);
        snapshot = decoded;
      }
      let clip: Buffer | undefined;
      if (rawSample.clipBase64 !== undefined) {
        const decoded = decodeBase64Strict(rawSample.clipBase64);
        if (!decoded) throw new Error(`备份中的样本 ${eventId} 的片段不是有效的 base64`);
        clip = decoded;
      }
      if (!snapshot && !clip) throw new Error(`备份中的样本 ${eventId} 缺少快照与片段`);

      const meta: SampleMeta = {
        version: SAMPLE_META_VERSION,
        eventId,
        createdAt,
        event: sampleEvent,
        files: {
          ...(snapshot ? { snapshot: SAMPLE_SNAPSHOT_FILE } : {}),
          ...(clip ? { clip: SAMPLE_CLIP_FILE } : {}),
        },
      };
      const note = optionalText(metaRaw.note, 500);
      if (note !== undefined) meta.note = note;
      const actor = optionalText(metaRaw.actor, 60);
      if (actor !== undefined) meta.actor = actor;
      parsedSamples.push({ eventId, meta, snapshot, clip });
    });
    samples = parsedSamples;
  }

  return { config, events, snapshots, clips, samples };
}

function sampleMetaFromFile(filePath: string): SampleMeta | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!isPlainObject(parsed)) return null;
    if (typeof parsed.eventId !== 'string' || !parsed.eventId) return null;
    if (finiteNumber(parsed.createdAt) === undefined) return null;
    if (!isPlainObject(parsed.event)) return null;
    return parsed as unknown as SampleMeta;
  } catch {
    return null;
  }
}

function fileSizeOrZero(filePath: string): number {
  try {
    return statSync(filePath).size;
  } catch {
    return 0;
  }
}

/** 递归统计目录内所有普通文件字节数（跳过符号链接与子目录循环）。 */
function directoryBytes(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) total += directoryBytes(full);
    else if (entry.isFile()) total += fileSizeOrZero(full);
  }
  return total;
}

/* ------------------------------------------------------------------ */
/* AppStore                                                            */
/* ------------------------------------------------------------------ */

export class AppStore {
  readonly dataDir: string;
  readonly snapshotsDir: string;
  readonly clipsDir: string;
  readonly samplesDir: string;
  readonly configPath: string;
  readonly eventsPath: string;
  private events: EventRecord[];

  constructor(dataDir: string) {
    this.dataDir = resolve(dataDir);
    this.snapshotsDir = join(this.dataDir, 'snapshots');
    this.clipsDir = join(this.dataDir, 'clips');
    this.samplesDir = join(this.dataDir, 'samples');
    this.configPath = join(this.dataDir, 'config.json');
    this.eventsPath = join(this.dataDir, 'events.json');
    mkdirSync(this.snapshotsDir, { recursive: true });
    mkdirSync(this.clipsDir, { recursive: true });
    mkdirSync(this.samplesDir, { recursive: true });
    this.events = this.readEvents();
  }

  /* ----------------------------- 配置 ----------------------------- */

  loadConfig(): AppConfig {
    try {
      if (!existsSync(this.configPath)) {
        const config = normalizeConfig(undefined);
        this.writeJsonAtomic(this.configPath, config);
        return config;
      }
      const parsed: unknown = JSON.parse(readFileSync(this.configPath, 'utf8'));
      return normalizeConfig(parsed);
    } catch (error) {
      console.error('[store] 读取配置失败，使用默认配置:', error);
      const backup = `${this.configPath}.corrupt-${Date.now()}`;
      try {
        if (existsSync(this.configPath)) renameSync(this.configPath, backup);
      } catch {
        /* ignore */
      }
      return normalizeConfig(undefined);
    }
  }

  saveConfig(input: AppConfig): AppConfig {
    const config = normalizeConfig(input);
    this.writeJsonAtomic(this.configPath, config);
    return config;
  }

  /* ----------------------------- 事件 ----------------------------- */

  listEvents(): EventRecord[] {
    return [...this.events]
      .sort((a, b) => b.triggeredAt - a.triggeredAt)
      .map((event) => this.withSnapshot(event));
  }

  addEvent(event: EventRecord, jpeg?: Buffer): EventRecord {
    let snapshotFile: string | undefined;
    if (jpeg && jpeg.length > 0) {
      const safeId = eventFileStem(event.id);
      snapshotFile = `${safeId}.jpg`;
      try {
        writeFileSync(join(this.snapshotsDir, snapshotFile), jpeg);
      } catch (error) {
        console.error('[store] 保存事件快照失败:', error);
        snapshotFile = undefined;
      }
    }
    const stored: EventRecord = { ...event, snapshotFile };
    // 场景级事件不携带 trackId；即使调用方误传也在此统一省略，保证内存/磁盘一致。
    if (isSceneRule(stored.type)) delete stored.trackId;
    delete stored.snapshotDataUrl;
    this.events.push(stored);
    try {
      this.writeJsonAtomic(this.eventsPath, this.events);
    } catch (error) {
      console.error('[store] 保存事件库失败:', error);
    }
    return this.withSnapshot(stored);
  }

  updateReview(id: string, status: ReviewStatus, note?: string, actor?: string): EventRecord | null {
    if (!isReviewStatus(status)) return null;
    const event = this.events.find((e) => e.id === id);
    if (!event) return null;
    this.applyReview(event, status, note, actor);
    try {
      this.writeJsonAtomic(this.eventsPath, this.events);
    } catch (error) {
      console.error('[store] 更新事件失败:', error);
    }
    return this.withSnapshot(event);
  }

  /**
   * 批量复核（#2）：一次持久化；缺失/非法 id 归入 missing。
   * 对已存在事件使用同一批状态与时间；reviewedBy 仅在传入 actor 时写入。
   */
  updateReviews(changes: EventReviewChange[], actor?: string): EventReviewBatchResult {
    const updatedIds: string[] = [];
    const updatedSet = new Set<string>();
    const missing: string[] = [];
    if (!Array.isArray(changes)) return { updated: [], missing };

    const now = Date.now();
    let changed = false;
    for (const change of changes) {
      if (!change || typeof change.id !== 'string' || !isReviewStatus(change.status)) continue;
      const event = this.events.find((e) => e.id === change.id);
      if (!event) {
        missing.push(change.id);
        continue;
      }
      this.applyReview(event, change.status, typeof change.note === 'string' ? change.note : undefined, actor, now);
      changed = true;
      if (!updatedSet.has(event.id)) {
        updatedSet.add(event.id);
        updatedIds.push(event.id);
      }
    }
    if (changed) {
      try {
        this.writeJsonAtomic(this.eventsPath, this.events);
      } catch (error) {
        console.error('[store] 批量更新事件失败:', error);
      }
    }
    return {
      updated: updatedIds
        .map((id) => this.events.find((event) => event.id === id))
        .filter((event): event is EventRecord => !!event)
        .map((event) => this.withSnapshot(event)),
      missing,
    };
  }

  clearEvents(): void {
    this.events = [];
    this.removeDirectoryContents(this.snapshotsDir);
    this.removeDirectoryContents(this.clipsDir);
    this.writeJsonAtomic(this.eventsPath, this.events);
  }

  /* ----------------------------- 短视频片段 ----------------------------- */

  /**
   * 写入事件短视频（WebM）并标记 clipReady。事件不存在返回 null。
   * 写入失败抛出异常（由 clipRecorder/main 捕获）。
   */
  setEventClip(id: string, webm: Buffer, durationMs?: number): EventRecord | null {
    const event = this.events.find((e) => e.id === id);
    if (!event) return null;
    if (!Buffer.isBuffer(webm) || webm.length === 0) throw new Error('短视频片段内容为空');
    const clipFile = `${eventFileStem(event.id)}.webm`;
    writeFileSync(join(this.clipsDir, clipFile), webm);
    if (event.clipFile && event.clipFile !== clipFile && isSafeMediaName(event.clipFile)) {
      try {
        const old = join(this.clipsDir, event.clipFile);
        if (existsSync(old)) unlinkSync(old);
      } catch {
        /* 清理旧片段失败不影响新片段 */
      }
    }
    event.clipFile = clipFile;
    event.clipReady = true;
    if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
      event.clipDurationMs = Math.round(durationMs);
    }
    try {
      this.writeJsonAtomic(this.eventsPath, this.events);
    } catch (error) {
      console.error('[store] 保存片段信息失败:', error);
    }
    return this.withSnapshot(event);
  }

  getEventClipBuffer(id: string): Buffer | null {
    const event = this.events.find((e) => e.id === id);
    if (!event?.clipFile || !isSafeMediaName(event.clipFile)) return null;
    try {
      const file = join(this.clipsDir, event.clipFile);
      return existsSync(file) ? readFileSync(file) : null;
    } catch (error) {
      console.warn('[store] 读取片段失败:', error);
      return null;
    }
  }

  /** 懒加载用：返回 `data:video/webm;base64,...`；无片段返回 null。 */
  getEventClip(id: string): string | null {
    const buffer = this.getEventClipBuffer(id);
    if (!buffer) return null;
    return `data:video/webm;base64,${buffer.toString('base64')}`;
  }

  /** 与 getEventClip 相同（语义化别名），便于主进程按数据 URL 使用。 */
  getEventClipDataUrl(id: string): string | null {
    return this.getEventClip(id);
  }

  /* ----------------------------- 留存清理 ----------------------------- */

  /**
   * 应用留存策略：
   * 1. 删除 triggeredAt 早于 now - days 的事件及其快照/片段；
   * 2. 清理 snapshots/clips 中未被任何事件引用的孤立文件；
   * 3. 若 dataDir 总字节数仍超过 maxBytes/maxStorageMb，从最旧事件开始删除，
   *    直到不超限或事件清空（样本库/审计/配置永不删除）。
   * 返回删除统计；仅清理事件/媒体，**不删除 samples/**。
   */
  applyRetention(options: RetentionOptions = {}): RetentionRunResult {
    const config = this.loadConfig();
    const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
    const days =
      typeof options.days === 'number' && Number.isFinite(options.days) && options.days > 0
        ? options.days
        : config.retention.days;
    const maxBytes =
      typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
        ? Math.floor(options.maxBytes)
        : Math.floor(
            (typeof options.maxStorageMb === 'number' && Number.isFinite(options.maxStorageMb) && options.maxStorageMb > 0
              ? options.maxStorageMb
              : config.retention.maxStorageMb) *
              1024 *
              1024,
          );

    const stats: RetentionRunResult = {
      removedEvents: 0,
      removedSnapshots: 0,
      removedClips: 0,
      freedBytes: 0,
      remainingEvents: 0,
      ranAt: now,
    };
    const cutoff = now - days * DAY_MS;
    let eventsChanged = false;

    // 1) 过期事件
    const kept: EventRecord[] = [];
    for (const event of this.events) {
      if (Number.isFinite(event.triggeredAt) && event.triggeredAt < cutoff) {
        stats.removedEvents += 1;
        eventsChanged = true;
      } else {
        kept.push(event);
      }
    }
    this.events = kept;

    // 2) 孤立媒体（所有未被引用文件都清掉；也覆盖之前删事件留下的快照/片段）
    this.cleanupOrphanMedia(stats);

    if (eventsChanged) this.writeJsonAtomic(this.eventsPath, this.events);

    // 3) 容量上限：从最旧事件开始删；每次删除后同步 events.json 再计算真实占用。
    let totalBytes = directoryBytes(this.dataDir);
    while (totalBytes > maxBytes && this.events.length > 0) {
      let oldestIndex = 0;
      for (let i = 1; i < this.events.length; i += 1) {
        if (this.events[i].triggeredAt < this.events[oldestIndex].triggeredAt) oldestIndex = i;
      }
      this.events.splice(oldestIndex, 1);
      stats.removedEvents += 1;
      this.cleanupOrphanMedia(stats);
      this.writeJsonAtomic(this.eventsPath, this.events);
      totalBytes = directoryBytes(this.dataDir);
    }

    stats.remainingEvents = this.events.length;
    return stats;
  }

  /** 存储占用统计；auditBytes 由调用方（AuditLog）传入。 */
  storageInfo(auditBytes = 0): StorageInfo {
    const snapshotFiles = this.listDirectoryFiles(this.snapshotsDir);
    const clipFiles = this.listDirectoryFiles(this.clipsDir);
    const samples = this.sampleSummary();
    const config = this.loadConfig();
    return {
      dataDir: this.dataDir,
      events: this.events.length,
      snapshots: snapshotFiles.length,
      clips: clipFiles.length,
      samples: samples.count,
      snapshotsBytes: snapshotFiles.reduce((sum, item) => sum + item.size, 0),
      clipsBytes: clipFiles.reduce((sum, item) => sum + item.size, 0),
      samplesBytes: samples.bytes,
      auditBytes: Math.max(0, Math.floor(auditBytes)),
      totalBytes: directoryBytes(this.dataDir),
      retention: config.retention,
    };
  }

  /** storageInfo 的别名。 */
  getStorageInfo(auditBytes = 0): StorageInfo {
    return this.storageInfo(auditBytes);
  }

  /* ----------------------------- 误报样本库 ----------------------------- */

  /**
   * 把一个事件保存为误报样本（快照 + 片段 + meta.json，复制而非移动；样本库独立于事件留存）。
   * - 重复加入同一事件：去重，不重复计数/覆盖已有样本；
   * - 事件不存在 → saved:false；事件没有任何媒体 → saved:false；
   * - 事件样本加入后设置 event.sampleSavedAt 并持久化。
   */
  addSample(eventId: string, note?: string, actor?: string): AddSampleResult {
    const countNow = (): number => this.sampleSummary().count;
    if (typeof eventId !== 'string' || !eventId) {
      return { saved: false, error: '事件不存在', count: countNow() };
    }
    const event = this.events.find((e) => e.id === eventId);
    if (!event) return { saved: false, error: '事件不存在', count: countNow() };

    // 去重：按 eventId 找到已有样本目录（考虑目录名冲突时的后缀形式）
    const createdAt = Date.now();
    const base = sampleDirBase(eventId);
    const candidates = [base, `${base.slice(0, 70)}-${shortHash(eventId)}`];
    for (const name of candidates) {
      const existing = sampleMetaFromFile(join(this.samplesDir, name, 'meta.json'));
      if (existing && existing.eventId === eventId) {
        if (event.sampleSavedAt === undefined) {
          event.sampleSavedAt = existing.createdAt;
          try {
            this.writeJsonAtomic(this.eventsPath, this.events);
          } catch (error) {
            console.error('[store] 保存样本标记失败:', error);
          }
        }
        return { saved: true, id: eventId, count: countNow() };
      }
    }

    const snapshotBuffer = this.readEventMedia(event.snapshotFile, this.snapshotsDir);
    const clipBuffer = this.readEventMedia(event.clipFile, this.clipsDir);
    if (!snapshotBuffer && !clipBuffer) {
      return { saved: false, error: '事件没有可保存的快照或片段', count: countNow() };
    }

    // 选择目标目录：优先 base；若被其它事件占用则用带 hash 后缀的目录
    let dirName = base;
    let existingOther = sampleMetaFromFile(join(this.samplesDir, dirName, 'meta.json'));
    if (existingOther && existingOther.eventId !== eventId) {
      dirName = `${base.slice(0, 70)}-${shortHash(eventId)}`;
      existingOther = sampleMetaFromFile(join(this.samplesDir, dirName, 'meta.json'));
      if (existingOther && existingOther.eventId !== eventId) {
        let counter = 1;
        while (existsSync(join(this.samplesDir, `${dirName}-${counter}`))) counter += 1;
        dirName = `${dirName}-${counter}`;
      }
    }

    const previousSampleSavedAt = event.sampleSavedAt;
    event.sampleSavedAt = createdAt;
    const metaEvent = this.stripEvent(event);
    const files: SampleMeta['files'] = {};
    if (snapshotBuffer) files.snapshot = SAMPLE_SNAPSHOT_FILE;
    if (clipBuffer) files.clip = SAMPLE_CLIP_FILE;
    const meta: SampleMeta = {
      version: SAMPLE_META_VERSION,
      eventId,
      createdAt,
      ...(typeof note === 'string' && note.trim() ? { note: note.trim().slice(0, 500) } : {}),
      ...(typeof actor === 'string' && actor.trim() ? { actor: actor.trim().slice(0, 60) } : {}),
      event: metaEvent,
      files,
    };

    const finalDir = join(this.samplesDir, dirName);
    const tempDir = join(this.samplesDir, `.tmp-sample-${process.pid}-${createdAt}-${Math.random().toString(36).slice(2, 8)}`);
    try {
      mkdirSync(tempDir, { recursive: true });
      if (snapshotBuffer) writeFileSync(join(tempDir, SAMPLE_SNAPSHOT_FILE), snapshotBuffer);
      if (clipBuffer) writeFileSync(join(tempDir, SAMPLE_CLIP_FILE), clipBuffer);
      writeFileSync(join(tempDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
      if (existsSync(finalDir)) rmSync(finalDir, { recursive: true, force: true });
      renameSync(tempDir, finalDir);
    } catch (error) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      // 回滚内存标记，避免 UI 显示“已保存”但磁盘没有
      if (event.sampleSavedAt === createdAt) {
        if (previousSampleSavedAt === undefined) delete event.sampleSavedAt;
        else event.sampleSavedAt = previousSampleSavedAt;
      }
      return {
        saved: false,
        error: error instanceof Error ? error.message : '保存样本失败',
        count: countNow(),
      };
    }

    try {
      this.writeJsonAtomic(this.eventsPath, this.events);
    } catch (error) {
      console.error('[store] 保存样本标记失败:', error);
    }
    return { saved: true, id: eventId, count: countNow() };
  }

  /** 样本数量 / 占用字节 / 最近加入时间。 */
  sampleSummary(): SampleSummary {
    const entries = this.readSampleDirs();
    if (entries.length === 0) return { count: 0, bytes: 0 };
    let bytes = 0;
    let lastAt = 0;
    for (const entry of entries) {
      bytes += directoryBytes(entry.dir);
      lastAt = Math.max(lastAt, entry.meta.createdAt);
    }
    return lastAt > 0 ? { count: entries.length, bytes, lastAt } : { count: entries.length, bytes };
  }

  /**
   * 生成样本库导出包（自包含：meta + 快照/片段 base64）。
   * 不修改磁盘；由 StorageService 负责写到文件。
   */
  buildSamplesBundle(now = Date.now()): SamplesBundle {
    const entries = this.readSampleDirs().sort((a, b) => a.meta.createdAt - b.meta.createdAt);
    const samples: SampleBundleEntry[] = [];
    for (const entry of entries) {
      const snapshot = this.readEventMedia(entry.meta.files?.snapshot, entry.dir);
      const clip = this.readEventMedia(entry.meta.files?.clip, entry.dir);
      samples.push({
        meta: entry.meta,
        ...(snapshot ? { snapshotBase64: snapshot.toString('base64') } : {}),
        ...(clip ? { clipBase64: clip.toString('base64') } : {}),
      });
    }
    return { format: SAMPLES_FORMAT, version: SAMPLES_VERSION, exportedAt: now, samples };
  }

  /** 清空样本库（删除 samples/ 下全部内容，清除事件上的 sampleSavedAt 标记）；不影响事件与留存。 */
  clearSamples(): ClearSamplesResult {
    let removed = 0;
    try {
      removed = this.sampleSummary().count;
      for (const entry of readdirSync(this.samplesDir, { withFileTypes: true })) {
        rmSync(join(this.samplesDir, entry.name), { recursive: true, force: true });
      }
    } catch (error) {
      return {
        cleared: false,
        removed: 0,
        error: error instanceof Error ? error.message : '清空样本库失败',
      };
    }
    // 样本文件已删除；事件上的“已采样”标记尽力清理（持久化失败不改变 cleared 结果）。
    let changed = false;
    for (const event of this.events) {
      if ('sampleSavedAt' in event) {
        delete event.sampleSavedAt;
        changed = true;
      }
    }
    if (changed) {
      try {
        this.writeJsonAtomic(this.eventsPath, this.events);
      } catch (error) {
        console.error('[store] 清除样本标记失败:', error);
      }
    }
    return { cleared: true, removed };
  }

  /* ----------------------------- 备份导出 / 导入 ----------------------------- */

  /**
   * 构建备份包：config（归一化后）、events（无 snapshotDataUrl）、被事件引用的
   * snapshots/clips（base64），可选 samples。不包含 security.json / audit.jsonl。
   * 缺失媒体的引用会从导出事件中移除，保证备份自洽可回导。
   */
  buildBackupBundle(options: BackupBundleOptions = {}): BackupBundle {
    const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
    const config = this.loadConfig();
    const events: EventRecord[] = [];
    const snapshots: Record<string, string> = {};
    const clips: Record<string, string> = {};

    for (const stored of this.events) {
      const event = this.stripEvent(stored);
      if (event.snapshotFile) {
        const buffer = this.readEventMedia(event.snapshotFile, this.snapshotsDir);
        if (buffer) snapshots[event.snapshotFile] = buffer.toString('base64');
        else delete event.snapshotFile;
      }
      if (event.clipFile) {
        const buffer = this.readEventMedia(event.clipFile, this.clipsDir);
        if (buffer) clips[event.clipFile] = buffer.toString('base64');
        else {
          delete event.clipFile;
          delete event.clipReady;
        }
      }
      events.push(event);
    }

    const bundle: BackupBundle = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: now,
      appVersion: APP_VERSION,
      config,
      events,
      snapshots,
      clips,
    };
    if (options.includeSamples === true) bundle.samples = this.buildSamplesBundle(now).samples;
    return bundle;
  }

  /**
   * 校验并原子导入备份：
   * - 先完整校验（版本/格式/事件/媒体/样本）并写入 `<dataDir>/.import-stage-*`；
   * - 再把现有 config/events/snapshots/clips（若包含 samples 则连同 samples）移入
   *   `.import-backup-*`，随后把暂存内容换入；任何一步失败都会回滚已移动内容；
   * - 校验/暂存失败不触碰现有数据；security.json、audit.jsonl 永不触碰。
   * - 备份中无 samples 字段时，保留现有样本库。
   */
  importBackupBundle(input: unknown): BackupImportResult {
    let parsed: ParsedBackup;
    try {
      parsed = parseBackupInput(input);
    } catch (error) {
      return { imported: false, error: error instanceof Error ? error.message : '备份内容无效' };
    }

    const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const stageDir = join(this.dataDir, `.import-stage-${token}`);
    const includeSamples = parsed.samples !== null;
    try {
      // 暂存
      mkdirSync(join(stageDir, 'snapshots'), { recursive: true });
      mkdirSync(join(stageDir, 'clips'), { recursive: true });
      for (const [name, buffer] of parsed.snapshots) {
        writeFileSync(join(stageDir, 'snapshots', name), buffer);
      }
      for (const [name, buffer] of parsed.clips) {
        writeFileSync(join(stageDir, 'clips', name), buffer);
      }

      if (includeSamples && parsed.samples) {
        mkdirSync(join(stageDir, 'samples'), { recursive: true });
        const usedDirs = new Set<string>();
        for (const sample of parsed.samples) {
          let dirName = sampleDirBase(sample.eventId);
          if (usedDirs.has(dirName)) dirName = `${dirName.slice(0, 70)}-${shortHash(sample.eventId)}`;
          let suffix = 1;
          while (usedDirs.has(dirName)) {
            dirName = `${sampleDirBase(sample.eventId).slice(0, 60)}-${shortHash(`${sample.eventId}:${suffix}`)}`;
            suffix += 1;
          }
          usedDirs.add(dirName);
          const sampleDir = join(stageDir, 'samples', dirName);
          mkdirSync(sampleDir, { recursive: true });
          writeFileSync(join(sampleDir, 'meta.json'), JSON.stringify(sample.meta, null, 2), 'utf8');
          if (sample.snapshot) writeFileSync(join(sampleDir, SAMPLE_SNAPSHOT_FILE), sample.snapshot);
          if (sample.clip) writeFileSync(join(sampleDir, SAMPLE_CLIP_FILE), sample.clip);
        }
      }

      this.writeJsonAtomic(join(stageDir, 'config.json'), parsed.config);
      this.writeJsonAtomic(join(stageDir, 'events.json'), parsed.events);

      this.commitStagedImport(stageDir, token, includeSamples);
      this.events = parsed.events;
      return { imported: true, config: parsed.config, eventsCount: parsed.events.length };
    } catch (error) {
      // 提交失败时 commitStagedImport 已尝试回滚；这里只返回错误并清理暂存。
      return { imported: false, error: error instanceof Error ? error.message : '导入失败' };
    } finally {
      try {
        if (existsSync(stageDir)) rmSync(stageDir, { recursive: true, force: true });
      } catch {
        /* 清理失败不影响结果 */
      }
      // 注意：`.import-backup-*` 只在导入成功或回滚完成时由 commitStagedImport 清理；
      // 回滚不完整时保留，供人工恢复，不能在这里删除。
    }
  }

  /** 解析并导入 JSON 文本（语法错误也返回 imported:false，不抛异常）。 */
  importBackupJson(text: string): BackupImportResult {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { imported: false, error: '备份文件不是有效的 JSON' };
    }
    return this.importBackupBundle(parsed);
  }

  writeCsv(filePath: string, csv: string): string {
    const target = resolve(filePath);
    writeFileSync(target, `\uFEFF${csv}`, 'utf8');
    return target;
  }

  /* ----------------------------- 内部：事件/复核 ----------------------------- */

  private applyReview(
    event: EventRecord,
    status: ReviewStatus,
    note: string | undefined,
    actor: string | undefined,
    now = Date.now(),
  ): void {
    event.reviewStatus = status;
    if (typeof note === 'string') event.reviewNote = note.slice(0, 500);
    if (status === 'open') {
      delete event.reviewedAt;
      delete event.reviewedBy;
    } else {
      event.reviewedAt = now;
      if (typeof actor === 'string' && actor.trim()) event.reviewedBy = actor.trim().slice(0, 60);
    }
  }

  private stripEvent(event: EventRecord): EventRecord {
    const copy: EventRecord = { ...event };
    delete copy.snapshotDataUrl;
    return copy;
  }

  private readEventMedia(fileName: string | undefined, dir: string): Buffer | null {
    if (!fileName || !isSafeMediaName(fileName)) return null;
    try {
      const file = join(dir, fileName);
      return existsSync(file) ? readFileSync(file) : null;
    } catch {
      return null;
    }
  }

  private readEvents(): EventRecord[] {
    try {
      if (!existsSync(this.eventsPath)) return [];
      const parsed: unknown = JSON.parse(readFileSync(this.eventsPath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((e): e is EventRecord => !!e && typeof e === 'object' && typeof (e as EventRecord).id === 'string')
        .map((e) => {
          const event: EventRecord = { ...e, snapshotDataUrl: undefined };
          // 兼容旧数据：场景级事件即使磁盘上带了 trackId，读取后也按契约省略。
          if (isSceneRule(event.type)) delete event.trackId;
          return event;
        });
    } catch (error) {
      console.error('[store] 读取事件失败，忽略损坏的事件库:', error);
      try {
        if (existsSync(this.eventsPath)) renameSync(this.eventsPath, `${this.eventsPath}.corrupt-${Date.now()}`);
      } catch {
        /* ignore */
      }
      return [];
    }
  }

  private withSnapshot(event: EventRecord): EventRecord {
    const copy = { ...event };
    delete copy.snapshotDataUrl;
    if (event.snapshotFile && isSafeMediaName(event.snapshotFile)) {
      const file = join(this.snapshotsDir, event.snapshotFile);
      try {
        if (existsSync(file)) {
          const base64 = readFileSync(file).toString('base64');
          copy.snapshotDataUrl = `data:image/jpeg;base64,${base64}`;
        }
      } catch (error) {
        console.warn('[store] 读取快照失败:', error);
      }
    }
    return copy;
  }

  /* ----------------------------- 内部：媒体/目录 ----------------------------- */

  private listDirectoryFiles(dir: string): Array<{ name: string; size: number }> {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const files: Array<{ name: string; size: number }> = [];
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isFile()) files.push({ name: entry.name, size: fileSizeOrZero(full) });
    }
    return files;
  }

  private removeDirectoryContents(dir: string): void {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      try {
        rmSync(join(dir, entry.name), { recursive: true, force: true });
      } catch (error) {
        console.warn('[store] 清理目录内容失败:', error);
      }
    }
  }

  /**
   * 删除 snapshots/clips 中没有被任何现存事件引用的文件，累加统计。
   * 不触碰 samplesDir。
   */
  private cleanupOrphanMedia(stats: RetentionRunResult): void {
    const referencedSnapshots = new Set<string>();
    const referencedClips = new Set<string>();
    for (const event of this.events) {
      if (event.snapshotFile && isSafeMediaName(event.snapshotFile)) referencedSnapshots.add(event.snapshotFile);
      if (event.clipFile && isSafeMediaName(event.clipFile)) referencedClips.add(event.clipFile);
    }

    for (const [dir, referenced, counter] of [
      [this.snapshotsDir, referencedSnapshots, 'removedSnapshots'] as const,
      [this.clipsDir, referencedClips, 'removedClips'] as const,
    ]) {
      for (const file of this.listDirectoryFiles(dir)) {
        if (referenced.has(file.name)) continue;
        try {
          unlinkSync(join(dir, file.name));
          stats[counter] += 1;
          stats.freedBytes += file.size;
        } catch (error) {
          console.warn('[store] 清理孤立媒体失败:', error);
        }
      }
    }
  }


  /* ----------------------------- 内部：样本目录 ----------------------------- */

  private readSampleDirs(): Array<{ dir: string; meta: SampleMeta }> {
    let entries: Dirent[];
    try {
      entries = readdirSync(this.samplesDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const result: Array<{ dir: string; meta: SampleMeta }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = join(this.samplesDir, entry.name);
      const meta = sampleMetaFromFile(join(dir, 'meta.json'));
      if (meta) result.push({ dir, meta });
    }
    return result;
  }

  /* ----------------------------- 内部：导入提交 ----------------------------- */

  private commitStagedImport(stageDir: string, token: string, includeSamples: boolean): void {
    const items = ['config.json', 'events.json', 'snapshots', 'clips', ...(includeSamples ? ['samples'] : [])];
    const backupDir = join(this.dataDir, `.import-backup-${token}`);
    const movedToBackup: string[] = [];
    const placed: string[] = [];

    try {
      mkdirSync(backupDir, { recursive: true });
      // 1) 移走现有数据（保留在 backupDir，便于失败回滚）
      for (const item of items) {
        const current = join(this.dataDir, item);
        if (existsSync(current)) {
          renameSync(current, join(backupDir, item));
          movedToBackup.push(item);
        }
      }
      // 2) 换入暂存内容
      for (const item of items) {
        const source = join(stageDir, item);
        if (!existsSync(source)) throw new Error(`导入暂存缺少 ${item}`);
        renameSync(source, join(this.dataDir, item));
        placed.push(item);
      }
    } catch (error) {
      const rollbackErrors: string[] = [];
      // 回滚：先移除已换入项，再恢复备份项
      for (const item of placed) {
        try {
          rmSync(join(this.dataDir, item), { recursive: true, force: true });
        } catch (rollbackError) {
          rollbackErrors.push(`${item}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
        }
      }
      for (const item of movedToBackup) {
        try {
          renameSync(join(backupDir, item), join(this.dataDir, item));
        } catch (rollbackError) {
          rollbackErrors.push(`${item}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
        }
      }
      try {
        if (rollbackErrors.length === 0 && existsSync(backupDir)) rmSync(backupDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        rollbackErrors.length > 0
          ? `导入替换失败：${message}；回滚未完全成功：${rollbackErrors.join('; ')}`
          : `导入替换失败（已回滚）：${message}`,
      );
    }

    // 成功：清理旧数据备份；调用方 finally 清理暂存
    try {
      if (existsSync(backupDir)) rmSync(backupDir, { recursive: true, force: true });
    } catch (error) {
      console.warn('[store] 清理导入备份目录失败:', error);
    }
  }

  /* ----------------------------- 内部：配置写入 ----------------------------- */

  private writeJsonAtomic(filePath: string, value: unknown): void {
    mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    renameSync(tmp, filePath);
  }
}

