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

  it('场景事件省略 trackId：内存、events.json 与重新加载后都不补 0；人员事件缺失也不补 0', () => {
    const { store } = tempStore();
    // 场景事件即使调用方误传 trackId，也按场景规则省略。
    const scene = store.addEvent(
      makeEvent({ id: 'evt-fire', type: 'fire', trackId: 0, triggeredAt: 4000 }),
      undefined,
    );
    expect(scene).not.toHaveProperty('trackId');
    // 人员事件缺失 trackId：保持省略，不回落为 0。
    const person = makeEvent({ id: 'evt-no-track', type: 'helmet', triggeredAt: 5000 });
    delete person.trackId;
    const savedPerson = store.addEvent(person, undefined);
    expect(savedPerson).not.toHaveProperty('trackId');
    expect(store.listEvents().find((e) => e.id === 'evt-fire')).not.toHaveProperty('trackId');

    const disk = JSON.parse(readFileSync(store.eventsPath, 'utf8')) as Array<Record<string, unknown>>;
    expect(disk).toHaveLength(2);
    for (const event of disk) {
      expect(Object.prototype.hasOwnProperty.call(event, 'trackId'), String(event.id)).toBe(false);
    }

    // 旧数据兼容：events.json 里场景事件带了 trackId，重新加载后也按契约省略。
    const legacy = JSON.parse(readFileSync(store.eventsPath, 'utf8')) as Array<Record<string, unknown>>;
    legacy.find((event) => event.id === 'evt-fire')!.trackId = 7;
    writeFileSync(store.eventsPath, JSON.stringify(legacy), 'utf8');
    const reopened = new AppStore(store.dataDir);
    const loaded = reopened.listEvents();
    expect(loaded.find((e) => e.id === 'evt-fire')).not.toHaveProperty('trackId');
    expect(loaded.find((e) => e.id === 'evt-no-track')).not.toHaveProperty('trackId');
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
    expect(cfg.version).toBe(2);
    expect(cfg.cameras).toHaveLength(1);
  });

  it('批量复核：一次持久化、共享复核时间/复核人，缺失 id 返回 missing，可撤销回 open', () => {
    const { store } = tempStore();
    store.addEvent(makeEvent({ id: 'evt-a', triggeredAt: 1000 }));
    store.addEvent(makeEvent({ id: 'evt-b', triggeredAt: 2000 }));
    store.addEvent(makeEvent({ id: 'evt-c', triggeredAt: 3000 }));

    const before = Date.now();
    const result = store.updateReviews(
      [
        { id: 'evt-a', status: 'confirmed', note: '已确认' },
        { id: 'evt-b', status: 'false_positive', note: '误报' },
        { id: 'evt-missing', status: 'confirmed' },
      ],
      '张三',
    );
    expect(result.updated.map((e) => e.id).sort()).toEqual(['evt-a', 'evt-b']);
    expect(result.missing).toEqual(['evt-missing']);
    const a = result.updated.find((e) => e.id === 'evt-a')!;
    const b = result.updated.find((e) => e.id === 'evt-b')!;
    expect(a.reviewStatus).toBe('confirmed');
    expect(a.reviewNote).toBe('已确认');
    expect(a.reviewedBy).toBe('张三');
    expect(a.reviewedAt).toBeGreaterThanOrEqual(before);
    expect(b.reviewStatus).toBe('false_positive');
    expect(b.reviewNote).toBe('误报');
    expect(b.reviewedBy).toBe('张三');
    expect(b.reviewedAt).toBe(a.reviewedAt);

    // 重新打开：批量结果已持久化
    const reopened = new AppStore(store.dataDir);
    const persisted = reopened.listEvents().find((e) => e.id === 'evt-a');
    expect(persisted?.reviewStatus).toBe('confirmed');
    expect(persisted?.reviewedBy).toBe('张三');

    // 撤销回 open：清除复核时间与复核人，备注可由调用方恢复
    const undo = store.updateReviews([{ id: 'evt-a', status: 'open', note: '已确认' }], '李四');
    expect(undo.updated).toHaveLength(1);
    expect(undo.updated[0].reviewStatus).toBe('open');
    expect(undo.updated[0].reviewedAt).toBeUndefined();
    expect(undo.updated[0].reviewedBy).toBeUndefined();
    expect(undo.updated[0].reviewNote).toBe('已确认');

    // 非法状态/非法条目被忽略，不误伤其它事件
    const ignored = store.updateReviews([
      { id: 'evt-a', status: 'bogus' as never, note: 'x' },
      { id: 'evt-c', status: 'confirmed' },
    ]);
    expect(ignored.updated.map((e) => e.id)).toEqual(['evt-c']);
    expect(store.listEvents().find((e) => e.id === 'evt-a')?.reviewStatus).toBe('open');

    // 单条更新同样记录复核时间/复核人；未知 id 返回 null
    const single = store.updateReview('evt-b', 'confirmed', '复核', '王五');
    expect(single?.reviewedBy).toBe('王五');
    expect(single?.reviewedAt).toBeGreaterThanOrEqual(before);
    expect(store.updateReview('missing', 'confirmed')).toBeNull();
  });

  it('短视频片段：写入/懒加载/持久化，清空事件时一并删除快照与片段', () => {
    const { store } = tempStore();
    const event = store.addEvent(
      makeEvent({ id: 'evt-clip', triggeredAt: 1000 }),
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    );
    const clip = Buffer.from('fake-webm-bytes-for-store-test');
    const updated = store.setEventClip(event.id, clip, 6500);
    expect(updated?.clipFile).toBe('evt-clip.webm');
    expect(updated?.clipReady).toBe(true);
    expect(updated?.clipDurationMs).toBe(6500);
    expect(existsSync(join(store.clipsDir, 'evt-clip.webm'))).toBe(true);
    expect(store.getEventClipBuffer(event.id)?.equals(clip)).toBe(true);
    const dataUrl = store.getEventClip(event.id);
    expect(dataUrl?.startsWith('data:video/webm;base64,')).toBe(true);
    expect(store.getEventClipDataUrl(event.id)).toBe(dataUrl);
    expect(store.getEventClip('missing')).toBeNull();
    expect(store.setEventClip('missing', clip)).toBeNull();
    expect(() => store.setEventClip(event.id, Buffer.alloc(0))).toThrow();

    const reopened = new AppStore(store.dataDir);
    expect(reopened.getEventClipBuffer(event.id)?.equals(clip)).toBe(true);
    expect(reopened.listEvents()[0].clipFile).toBe('evt-clip.webm');
    // events.json 只保存文件名，不内联 base64
    const raw = readFileSync(reopened.eventsPath, 'utf8');
    expect(raw).toContain('evt-clip.webm');
    expect(raw).not.toContain(clip.toString('base64'));

    store.clearEvents();
    expect(store.listEvents()).toHaveLength(0);
    expect(store.getEventClip(event.id)).toBeNull();
    expect(existsSync(join(store.clipsDir, 'evt-clip.webm'))).toBe(false);
    expect(existsSync(join(store.snapshotsDir, 'evt-clip.jpg'))).toBe(false);
  });

  it('v1 配置与事件迁移：自动归一化为 v2，旧事件与快照仍可读取', () => {
    const { store, dir } = tempStore();
    writeFileSync(
      store.configPath,
      JSON.stringify({
        version: 1,
        activeCameraId: 'cam-legacy',
        cameras: [
          {
            id: 'cam-legacy',
            name: '旧工位',
            zones: [],
            rules: { helmet: { enabled: true, confirmSec: 2, cooldownSec: 60 } },
          },
        ],
        general: {
          analysisFps: 2,
          sensitivity: 'low',
          audioEnabled: true,
          speechEnabled: false,
          showSkeleton: false,
        },
        activeSource: null,
      }),
      'utf8',
    );
    writeFileSync(
      store.eventsPath,
      JSON.stringify([makeEvent({ id: 'evt-v1', triggeredAt: 1000, snapshotFile: 'evt-v1.jpg' })]),
      'utf8',
    );
    writeFileSync(join(store.snapshotsDir, 'evt-v1.jpg'), Buffer.from([1, 2, 3, 4]));

    const reopened = new AppStore(dir);
    const cfg = reopened.loadConfig();
    expect(cfg.version).toBe(2);
    expect(cfg.cameras[0].id).toBe('cam-legacy');
    expect(cfg.cameras[0].name).toBe('旧工位');
    expect(cfg.cameras[0].rules.helmet.enabled).toBe(true);
    expect(cfg.cameras[0].rules.running.enabled).toBe(false);
    expect(cfg.general.sensitivity).toBe('low');
    expect(cfg.general.audioVolume).toBe(0.8);
    expect(cfg.retention.days).toBe(30);
    expect(cfg.notifications.enabled).toBe(false);
    expect(cfg.duty.minimizeToTray).toBe(false);

    const events = reopened.listEvents();
    expect(events).toHaveLength(1);
    expect(events[0].id).toBe('evt-v1');
    expect(events[0].snapshotDataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true);
  });

  it('留存按天：删除过期事件、其媒体与孤立文件，样本库不受影响', () => {
    const { store } = tempStore();
    const now = 1_700_000_000_000;
    const day = 24 * 60 * 60 * 1000;
    const oldSnap = Buffer.alloc(100, 1);
    const newSnap = Buffer.alloc(200, 2);
    const oldClip = Buffer.alloc(150, 3);
    const newClip = Buffer.alloc(250, 4);
    store.addEvent(makeEvent({ id: 'evt-old', triggeredAt: now - 10 * day, startedAt: now - 10 * day }), oldSnap);
    store.addEvent(makeEvent({ id: 'evt-new', triggeredAt: now - 2 * day, startedAt: now - 2 * day }), newSnap);
    store.setEventClip('evt-old', oldClip, 1000);
    store.setEventClip('evt-new', newClip, 1000);
    expect(store.addSample('evt-old', '旧事件样本').saved).toBe(true);
    writeFileSync(join(store.snapshotsDir, 'orphan.jpg'), Buffer.alloc(11, 5));
    writeFileSync(join(store.clipsDir, 'orphan.webm'), Buffer.alloc(13, 6));

    const cfg = store.loadConfig();
    cfg.retention.days = 7;
    store.saveConfig(cfg);

    const result = store.applyRetention({ now });
    expect(result.removedEvents).toBe(1);
    expect(result.removedSnapshots).toBe(2); // 旧事件快照 + 孤立快照
    expect(result.removedClips).toBe(2); // 旧事件片段 + 孤立片段
    expect(result.freedBytes).toBe(100 + 150 + 11 + 13);
    expect(result.remainingEvents).toBe(1);
    expect(result.ranAt).toBe(now);
    expect(store.listEvents().map((e) => e.id)).toEqual(['evt-new']);
    expect(existsSync(join(store.snapshotsDir, 'evt-old.jpg'))).toBe(false);
    expect(existsSync(join(store.clipsDir, 'evt-old.webm'))).toBe(false);
    expect(existsSync(join(store.snapshotsDir, 'orphan.jpg'))).toBe(false);
    expect(existsSync(join(store.clipsDir, 'orphan.webm'))).toBe(false);
    expect(existsSync(join(store.snapshotsDir, 'evt-new.jpg'))).toBe(true);
    expect(store.getEventClip('evt-new')).not.toBeNull();
    // 样本库未被留存清理触碰，且仍可导出（即使源事件已被删）
    const summary = store.sampleSummary();
    expect(summary.count).toBe(1);
    const bundle = store.buildSamplesBundle(now);
    expect(bundle.samples).toHaveLength(1);
    expect(bundle.samples[0].meta.eventId).toBe('evt-old');
    expect(bundle.samples[0].snapshotBase64).toBe(oldSnap.toString('base64'));
    expect(bundle.samples[0].clipBase64).toBe(oldClip.toString('base64'));
  });

  it('留存按容量：从最旧事件开始删除，剩余占用回落到上限内', () => {
    const { store } = tempStore();
    const now = 1_700_000_000_000;
    store.addEvent(makeEvent({ id: 'evt-a', triggeredAt: now - 3000 }), Buffer.alloc(1000, 1));
    store.addEvent(makeEvent({ id: 'evt-b', triggeredAt: now - 2000 }), Buffer.alloc(1000, 2));
    store.addEvent(makeEvent({ id: 'evt-c', triggeredAt: now - 1000 }), Buffer.alloc(1000, 3));
    const before = store.storageInfo().totalBytes;
    const result = store.applyRetention({ now, days: 3650, maxBytes: before - 100 });
    expect(result.removedEvents).toBe(1);
    expect(result.removedSnapshots).toBe(1);
    expect(result.remainingEvents).toBe(2);
    expect(store.listEvents().map((e) => e.id).sort()).toEqual(['evt-b', 'evt-c']);
    expect(existsSync(join(store.snapshotsDir, 'evt-a.jpg'))).toBe(false);
    expect(existsSync(join(store.snapshotsDir, 'evt-b.jpg'))).toBe(true);
    expect(store.storageInfo().totalBytes).toBeLessThanOrEqual(before - 100);

    // 极限容量：事件全部删除（也验证最旧优先的顺序）
    const tight = store.applyRetention({ now, days: 3650, maxBytes: 1 });
    expect(tight.removedEvents).toBe(2);
    expect(tight.remainingEvents).toBe(0);
    expect(store.listEvents()).toHaveLength(0);
    expect(store.getEventClip('evt-b')).toBeNull();
  });

  it('空间统计：事件/快照/片段/样本/审计字节与总量一致', () => {
    const { store } = tempStore();
    const snap = Buffer.alloc(100, 1);
    const clip = Buffer.alloc(60, 2);
    store.addEvent(makeEvent({ id: 'evt-stat', triggeredAt: 1000 }), snap);
    store.setEventClip('evt-stat', clip);
    store.addSample('evt-stat', '样本');
    const info = store.storageInfo(777);
    expect(info.events).toBe(1);
    expect(info.snapshots).toBe(1);
    expect(info.clips).toBe(1);
    expect(info.samples).toBe(1);
    expect(info.snapshotsBytes).toBe(100);
    expect(info.clipsBytes).toBe(60);
    expect(info.samplesBytes).toBeGreaterThan(0);
    expect(info.auditBytes).toBe(777);
    expect(info.totalBytes).toBeGreaterThanOrEqual(100 + 60 + info.samplesBytes);
    expect(info.retention.days).toBe(30);
    expect(info.dataDir).toBe(store.dataDir);
    expect(store.getStorageInfo(1).auditBytes).toBe(1);
  });
});
