import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AppConfig, EventRecord, ReviewStatus } from '../shared/types';
import { normalizeConfig } from '../shared/defaults';

/**
 * 本地持久化：config.json / events.json / snapshots/*.jpg
 * 不依赖 Electron，便于单元测试与后续复用。
 */
export class AppStore {
  readonly dataDir: string;
  readonly snapshotsDir: string;
  readonly configPath: string;
  readonly eventsPath: string;
  private events: EventRecord[];

  constructor(dataDir: string) {
    this.dataDir = resolve(dataDir);
    this.snapshotsDir = join(this.dataDir, 'snapshots');
    this.configPath = join(this.dataDir, 'config.json');
    this.eventsPath = join(this.dataDir, 'events.json');
    mkdirSync(this.snapshotsDir, { recursive: true });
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
      const safeId = event.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      snapshotFile = `${safeId}.jpg`;
      try {
        writeFileSync(join(this.snapshotsDir, snapshotFile), jpeg);
      } catch (error) {
        console.error('[store] 保存事件快照失败:', error);
        snapshotFile = undefined;
      }
    }
    const stored: EventRecord = { ...event, snapshotFile };
    delete stored.snapshotDataUrl;
    this.events.push(stored);
    try {
      this.writeJsonAtomic(this.eventsPath, this.events);
    } catch (error) {
      console.error('[store] 保存事件库失败:', error);
    }
    return this.withSnapshot(stored);
  }

  updateReview(id: string, status: ReviewStatus, note?: string): EventRecord | null {
    const event = this.events.find((e) => e.id === id);
    if (!event) return null;
    event.reviewStatus = status;
    if (typeof note === 'string') event.reviewNote = note.slice(0, 500);
    try {
      this.writeJsonAtomic(this.eventsPath, this.events);
    } catch (error) {
      console.error('[store] 更新事件失败:', error);
    }
    return this.withSnapshot(event);
  }

  clearEvents(): void {
    for (const event of this.events) {
      if (event.snapshotFile) {
        const file = join(this.snapshotsDir, event.snapshotFile);
        try {
          if (existsSync(file)) unlinkSync(file);
        } catch (error) {
          console.warn('[store] 清理快照失败:', error);
        }
      }
    }
    this.events = [];
    this.writeJsonAtomic(this.eventsPath, this.events);
  }

  writeCsv(filePath: string, csv: string): string {
    const target = resolve(filePath);
    writeFileSync(target, `\uFEFF${csv}`, 'utf8');
    return target;
  }

  /* ----------------------------- 内部 ----------------------------- */

  private readEvents(): EventRecord[] {
    try {
      if (!existsSync(this.eventsPath)) return [];
      const parsed: unknown = JSON.parse(readFileSync(this.eventsPath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((e): e is EventRecord => !!e && typeof e === 'object' && typeof (e as EventRecord).id === 'string')
        .map((e) => ({ ...e, snapshotDataUrl: undefined }));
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
    if (event.snapshotFile) {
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

  private writeJsonAtomic(filePath: string, value: unknown): void {
    mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    renameSync(tmp, filePath);
  }
}
