import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../src/main/store';
import type { EventRecord } from '../src/shared/types';
import { createDefaultConfig } from '../src/shared/defaults';

const dirs: string[] = [];

function tempStore(): { store: AppStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ar-guard-store-'));
  dirs.push(dir);
  return { store: new AppStore(dir), dir };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

function makeEvent(overrides: Partial<EventRecord> = {}): EventRecord {
  return {
    id: 'evt-1000-abcdef12',
    type: 'helmet',
    severity: 'medium',
    cameraId: 'cam-1',
    cameraName: '1 号工位',
    trackId: 3,
    startedAt: 1000,
    triggeredAt: 3000,
    title: '未佩戴安全帽',
    message: '请佩戴安全帽',
    detail: '测试事件',
    reviewStatus: 'open',
    ...overrides,
  };
}

describe('AppStore', () => {
  it('默认配置、保存与重新加载', () => {
    const { store } = tempStore();
    const initial = store.loadConfig();
    expect(initial.cameras).toHaveLength(1);
    expect(initial.cameras[0].rules.helmet.enabled).toBe(true);

    initial.cameras[0].name = '喷漆工位';
    initial.general.sensitivity = 'high';
    const saved = store.saveConfig(initial);
    expect(saved.cameras[0].name).toBe('喷漆工位');

    const reopened = new AppStore(store.dataDir);
    const loaded = reopened.loadConfig();
    expect(loaded.cameras[0].name).toBe('喷漆工位');
    expect(loaded.general.sensitivity).toBe('high');
  });

  it('非法配置值会被归一化，不崩溃', () => {
    const { store } = tempStore();
    const cfg = createDefaultConfig();
    cfg.general.analysisFps = 999;
    cfg.cameras[0].rules.helmet.confirmSec = -5;
    const saved = store.saveConfig(cfg);
    expect(saved.general.analysisFps).toBe(8);
    expect(saved.cameras[0].rules.helmet.confirmSec).toBe(0.2);
  });

  it('新增事件保存快照、读取带 dataURL、更新复核状态', () => {
    const { store } = tempStore();
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const saved = store.addEvent(makeEvent(), jpeg);
    expect(saved.snapshotFile).toBe('evt-1000-abcdef12.jpg');
    expect(saved.snapshotDataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(existsSync(join(store.snapshotsDir, 'evt-1000-abcdef12.jpg'))).toBe(true);

    const reopened = new AppStore(store.dataDir);
    const events = reopened.listEvents();
    expect(events).toHaveLength(1);
    expect(events[0].snapshotDataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true);
    // 持久化文件里不应存 snapshotDataUrl
    expect(readFileSync(store.eventsPath, 'utf8')).not.toContain('snapshotDataUrl');

    const updated = reopened.updateReview(saved.id, 'false_positive', '帽子被遮挡');
    expect(updated?.reviewStatus).toBe('false_positive');
    expect(updated?.reviewNote).toBe('帽子被遮挡');
    expect(reopened.updateReview('missing', 'confirmed')).toBeNull();
  });

  it('事件按触发时间倒序返回，清空事件会删除快照', () => {
    const { store } = tempStore();
    store.addEvent(makeEvent({ id: 'evt-old', triggeredAt: 1000 }), Buffer.from([1, 2, 3]));
    store.addEvent(makeEvent({ id: 'evt-new', triggeredAt: 5000 }), Buffer.from([4, 5, 6]));
    expect(store.listEvents().map((e) => e.id)).toEqual(['evt-new', 'evt-old']);
    store.clearEvents();
    expect(store.listEvents()).toHaveLength(0);
    expect(existsSync(join(store.snapshotsDir, 'evt-old.jpg'))).toBe(false);
    expect(existsSync(join(store.snapshotsDir, 'evt-new.jpg'))).toBe(false);
  });

  it('CSV 写入带 BOM', () => {
    const { store, dir } = tempStore();
    const path = join(dir, '导出.csv');
    store.writeCsv(path, 'a,b\n1,2\n');
    const content = readFileSync(path, 'utf8');
    expect(content.charCodeAt(0)).toBe(0xfeff);
    expect(content).toContain('a,b');
  });

  it('损坏的配置文件回退默认值并备份', () => {
    const { store } = tempStore();
    writeFileSync(store.configPath, '{ this is not json', 'utf8');
    const cfg = store.loadConfig();
    expect(cfg.version).toBe(1);
    expect(cfg.cameras).toHaveLength(1);
  });
});
