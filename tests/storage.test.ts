import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AppStore,
  BACKUP_FORMAT,
  BACKUP_VERSION,
  SAMPLES_FORMAT,
  type BackupBundle,
} from '../src/main/store';
import { StorageService } from '../src/main/storage';
import { AuditLog } from '../src/main/audit';
import { SecurityService } from '../src/main/security';
import { APP_VERSION, createDefaultConfig } from '../src/shared/defaults';
import type { EventRecord } from '../src/shared/types';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ar-guard-storage-'));
  dirs.push(dir);
  return dir;
}

interface Setup {
  dir: string;
  store: AppStore;
  audit: AuditLog;
  storage: StorageService;
}

function setup(): Setup {
  const dir = tempDir();
  const store = new AppStore(dir);
  const audit = new AuditLog(dir);
  const storage = new StorageService(store, { auditLog: audit });
  return { dir, store, audit, storage };
}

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

/** 添加事件 + 可选快照/片段。snapshot 传 null 表示不写快照；clip 省略/null 表示不写片段。 */
function seedEvent(
  store: AppStore,
  id: string,
  triggeredAt: number,
  options: { snapshot?: Buffer | null; clip?: Buffer | null } = {},
): void {
  const snapshot = options.snapshot === undefined ? Buffer.from(`snapshot:${id}`) : options.snapshot;
  store.addEvent(makeEvent({ id, triggeredAt, startedAt: triggeredAt - 100 }), snapshot ?? undefined);
  if (options.clip) store.setEventClip(id, options.clip, 5000);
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

describe('StorageService — 占用统计与留存', () => {
  it('storageInfo 汇总事件/快照/片段/样本/审计字节与留存配置', () => {
    const { store, audit, storage } = setup();
    seedEvent(store, 'evt-1', 1000, { snapshot: Buffer.alloc(100, 1), clip: Buffer.alloc(60, 2) });
    seedEvent(store, 'evt-2', 2000, { snapshot: Buffer.alloc(40, 3), clip: null });
    expect(store.addSample('evt-1', '误报').saved).toBe(true);
    audit.append('操作员', 'sample_added', '误报');
    audit.append('操作员', 'retention_run', '手动');
    const cfg = store.loadConfig();
    cfg.retention = { enabled: true, days: 14, maxStorageMb: 512 };
    store.saveConfig(cfg);

    const info = storage.getStorageInfo();
    expect(info.dataDir).toBe(store.dataDir);
    expect(info.events).toBe(2);
    expect(info.snapshots).toBe(2);
    expect(info.clips).toBe(1);
    expect(info.samples).toBe(1);
    expect(info.snapshotsBytes).toBe(140);
    expect(info.clipsBytes).toBe(60);
    expect(info.samplesBytes).toBeGreaterThan(0);
    expect(info.auditBytes).toBe(audit.sizeBytes());
    expect(info.auditBytes).toBeGreaterThan(0);
    expect(info.retention).toEqual({ enabled: true, days: 14, maxStorageMb: 512 });
    expect(info.totalBytes).toBeGreaterThanOrEqual(
      info.snapshotsBytes + info.clipsBytes + info.samplesBytes + info.auditBytes,
    );
  });

  it('runRetention：force 语义、过期清理、孤立文件清理，且样本库不被删除', () => {
    const { store, storage } = setup();
    const now = 1_700_000_000_000;
    const day = 24 * 60 * 60 * 1000;
    seedEvent(store, 'evt-old', now - 10 * day, { snapshot: Buffer.alloc(80, 1), clip: Buffer.alloc(30, 2) });
    seedEvent(store, 'evt-recent', now - day, { snapshot: Buffer.alloc(90, 3), clip: Buffer.alloc(40, 4) });
    expect(store.addSample('evt-old', '误报样本').saved).toBe(true);
    writeFileSync(join(store.clipsDir, 'orphan.webm'), Buffer.alloc(20, 9));

    const cfg = store.loadConfig();
    cfg.retention = { enabled: false, days: 7, maxStorageMb: 4096 };
    store.saveConfig(cfg);

    // force:false + 自动清理关闭 → 空操作，不清理孤立文件
    const noop = storage.runRetention({ force: false, now });
    expect(noop).toEqual({
      removedEvents: 0,
      removedSnapshots: 0,
      removedClips: 0,
      freedBytes: 0,
      remainingEvents: 2,
      ranAt: now,
    });
    expect(store.listEvents()).toHaveLength(2);
    expect(existsSync(join(store.clipsDir, 'orphan.webm'))).toBe(true);

    // 手动“立即清理”：默认 force=true，即使 enabled=false 也执行
    const manual = storage.runRetention({ now });
    expect(manual.removedEvents).toBe(1);
    expect(manual.removedSnapshots).toBe(1);
    expect(manual.removedClips).toBe(2); // 旧事件片段 + 孤立片段
    expect(manual.freedBytes).toBeGreaterThanOrEqual(80 + 30 + 20);
    expect(manual.remainingEvents).toBe(1);
    expect(manual.ranAt).toBe(now);
    expect(store.listEvents().map((e) => e.id)).toEqual(['evt-recent']);
    expect(existsSync(join(store.clipsDir, 'orphan.webm'))).toBe(false);
    expect(store.sampleSummary().count).toBe(1);
    expect(store.buildSamplesBundle().samples[0].meta.eventId).toBe('evt-old');

    // 开启自动清理后 force:false 才执行
    seedEvent(store, 'evt-old-2', now - 9 * day, { snapshot: Buffer.alloc(50, 5) });
    const cfg2 = store.loadConfig();
    cfg2.retention.enabled = true;
    store.saveConfig(cfg2);
    const auto = storage.runRetention({ force: false, now });
    expect(auto.removedEvents).toBe(1);
    expect(auto.remainingEvents).toBe(1);
    expect(auto.removedSnapshots).toBe(1);
    expect(store.sampleSummary().count).toBe(1);
  });
});

describe('StorageService — 备份导出 / 导入', () => {
  it('备份导出：含 config/events/媒体，不含 PIN、安全哈希与审计；只包含被引用媒体', () => {
    const { dir, store, audit, storage } = setup();
    const security = new SecurityService(dir, { scrypt: { N: 1024 }, auditLog: audit });
    expect(security.setPin('s1', '1357', undefined, '张三').ok).toBe(true);
    security.lock('s1');

    const cfg = createDefaultConfig();
    cfg.cameras[0].name = '备份工位';
    cfg.cameras[0].rules.helmet.confirmSec = 3.5;
    cfg.general.sensitivity = 'high';
    cfg.retention = { enabled: true, days: 12, maxStorageMb: 256 };
    store.saveConfig(cfg);

    seedEvent(store, 'evt-one', 1000, { snapshot: Buffer.from('snap-one'), clip: Buffer.from('clip-one') });
    seedEvent(store, 'evt-two', 2000, { snapshot: Buffer.from('snap-two'), clip: null });
    expect(store.addSample('evt-one', '误报').saved).toBe(true);
    audit.append('张三', 'audit_marker', '审计机密标记-AUDIT-SECRET');
    writeFileSync(join(store.snapshotsDir, 'orphan.jpg'), Buffer.from('orphan'));

    const backupPath = join(dir, 'backup.json');
    const result = storage.exportBackup(backupPath);
    expect(result.saved).toBe(true);
    expect(result.path).toBe(backupPath);
    expect(result.events).toBe(2);
    expect(result.snapshots).toBe(2);
    expect(result.clips).toBe(1);
    expect(result.bytes).toBeGreaterThan(0);

    const text = readFileSync(backupPath, 'utf8');
    const bundle = JSON.parse(text) as BackupBundle;
    expect(bundle.format).toBe(BACKUP_FORMAT);
    expect(bundle.version).toBe(BACKUP_VERSION);
    expect(bundle.exportedAt).toBeGreaterThan(0);
    expect(bundle.appVersion).toBe(APP_VERSION);
    expect(bundle.samples).toBeUndefined();
    expect(bundle.config.cameras[0].name).toBe('备份工位');
    expect(bundle.config.cameras[0].rules.helmet.confirmSec).toBe(3.5);
    expect(bundle.config.general.sensitivity).toBe('high');
    expect(bundle.config.retention.days).toBe(12);
    expect(bundle.events.map((e) => e.id).sort()).toEqual(['evt-one', 'evt-two']);
    for (const event of bundle.events) expect(event.snapshotDataUrl).toBeUndefined();
    expect(bundle.snapshots['evt-one.jpg']).toBe(Buffer.from('snap-one').toString('base64'));
    expect(bundle.snapshots['evt-two.jpg']).toBe(Buffer.from('snap-two').toString('base64'));
    expect(bundle.clips['evt-one.webm']).toBe(Buffer.from('clip-one').toString('base64'));
    expect(Object.keys(bundle.snapshots).sort()).toEqual(['evt-one.jpg', 'evt-two.jpg']);
    expect(Object.keys(bundle.clips)).toEqual(['evt-one.webm']);
    expect(Object.keys(bundle.snapshots)).not.toContain('orphan.jpg');

    // 不含 PIN / 安全哈希 / 盐 / 审计
    const securityFile = JSON.parse(readFileSync(join(dir, 'security.json'), 'utf8')) as {
      salt?: string;
      hash?: string;
    };
    expect(securityFile.salt).toBeTruthy();
    expect(securityFile.hash).toBeTruthy();
    expect(text).not.toContain('1357');
    expect(text).not.toContain(securityFile.salt!);
    expect(text).not.toContain(securityFile.hash!);
    expect(text).not.toContain('AUDIT-SECRET');
    expect(text).not.toContain('audit_marker');
    expect(text).not.toContain('security.json');
    expect(text).not.toContain('audit.jsonl');
    expect(bundle).not.toHaveProperty('security');
    expect(bundle).not.toHaveProperty('audit');
    expect(bundle).not.toHaveProperty('pin');

    // exportBackupJson 与文件内容语义一致（可解析、含同样事件）
    const jsonBundle = JSON.parse(storage.exportBackupJson()) as BackupBundle;
    expect(jsonBundle.format).toBe(BACKUP_FORMAT);
    expect(jsonBundle.events.map((e) => e.id).sort()).toEqual(['evt-one', 'evt-two']);
  });

  it('导入回导：完整恢复 config/events/媒体，替换旧数据，保留未包含的样本库与安全/审计文件', () => {
    const { dir, store, audit, storage } = setup();
    const security = new SecurityService(dir, { scrypt: { N: 1024 }, auditLog: audit });
    expect(security.setPin('s1', '1234').ok).toBe(true);

    const cfg = createDefaultConfig();
    cfg.cameras[0].name = '备份工位';
    cfg.cameras[0].rules.vest.cooldownSec = 45;
    cfg.general.sensitivity = 'high';
    store.saveConfig(cfg);
    seedEvent(store, 'evt-a', 1000, { snapshot: Buffer.from('snap-a'), clip: Buffer.from('clip-a') });
    seedEvent(store, 'evt-b', 2000, { snapshot: Buffer.from('snap-b'), clip: null });
    expect(store.addSample('evt-a', '样本保留').saved).toBe(true);

    const backupPath = join(dir, 'backup.json');
    expect(storage.exportBackup(backupPath).saved).toBe(true);
    const backupSnapshot = readFileSync(join(store.snapshotsDir, 'evt-a.jpg'));
    const backupClip = readFileSync(join(store.clipsDir, 'evt-a.webm'));

    // 破坏当前数据：清空事件、换配置、加事件、写审计
    store.clearEvents();
    seedEvent(store, 'evt-extra', 5000, { snapshot: Buffer.from('extra-snap') });
    const mutated = store.loadConfig();
    mutated.cameras[0].name = '被改掉的工位';
    mutated.general.sensitivity = 'low';
    store.saveConfig(mutated);
    audit.append('操作员', 'before_import', '导入前审计');
    const auditBefore = readFileSync(audit.filePath, 'utf8');
    const securityBefore = readFileSync(join(dir, 'security.json'), 'utf8');
    const samplesBefore = store.sampleSummary().count;

    const imported = storage.importBackupFromFile(backupPath);
    expect(imported.imported).toBe(true);
    expect(imported.eventsCount).toBe(2);
    expect(imported.config?.cameras[0].name).toBe('备份工位');
    expect(imported.config?.cameras[0].rules.vest.cooldownSec).toBe(45);
    expect(imported.config?.general.sensitivity).toBe('high');

    const events = store.listEvents();
    expect(events.map((e) => e.id).sort()).toEqual(['evt-a', 'evt-b']);
    const a = events.find((e) => e.id === 'evt-a')!;
    expect(a.snapshotDataUrl).toBe(`data:image/jpeg;base64,${backupSnapshot.toString('base64')}`);
    const clipDataUrl = store.getEventClip('evt-a');
    expect(clipDataUrl?.startsWith('data:video/webm;base64,')).toBe(true);
    expect(Buffer.from(clipDataUrl!.split(',')[1], 'base64').equals(backupClip)).toBe(true);
    expect(store.getEventClip('evt-extra')).toBeNull();
    expect(existsSync(join(store.snapshotsDir, 'evt-extra.jpg'))).toBe(false);
    // 重复导入（幂等）
    expect(storage.importBackupFromJson(readFileSync(backupPath, 'utf8')).imported).toBe(true);
    expect(store.listEvents()).toHaveLength(2);

    // 样本库（备份未包含）保持原样
    expect(store.sampleSummary().count).toBe(samplesBefore);
    // 安全 / 审计文件不被触碰
    expect(readFileSync(audit.filePath, 'utf8')).toBe(auditBefore);
    expect(readFileSync(join(dir, 'security.json'), 'utf8')).toBe(securityBefore);
    expect(readdirSync(dir).filter((name) => name.startsWith('.import-'))).toEqual([]);

    // 重新打开磁盘数据仍然一致
    const reopened = new AppStore(dir);
    expect(reopened.loadConfig().cameras[0].name).toBe('备份工位');
    expect(reopened.listEvents().map((e) => e.id).sort()).toEqual(['evt-a', 'evt-b']);
    expect(reopened.getEventClip('evt-a')).not.toBeNull();
  });

  it('备份往返：场景事件保持省略 trackId；导入不把缺失的 trackId 补成 0，场景事件带 trackId 也被省略', () => {
    const { dir, store, storage } = setup();
    // 场景事件（fire）与缺失 trackId 的人员事件
    store.addEvent(
      makeEvent({ id: 'evt-fire-scene', type: 'fire', trackId: 0, triggeredAt: 4000 }),
      Buffer.from('fire-snap'),
    );
    const person = makeEvent({ id: 'evt-helmet-no-track', type: 'helmet', triggeredAt: 5000 });
    delete person.trackId;
    store.addEvent(person, Buffer.from('helmet-snap'));

    const backupPath = join(dir, 'backup-trackid.json');
    expect(storage.exportBackup(backupPath).saved).toBe(true);
    const text = readFileSync(backupPath, 'utf8');
    const bundle = JSON.parse(text) as BackupBundle;
    for (const id of ['evt-fire-scene', 'evt-helmet-no-track']) {
      const event = bundle.events.find((item) => item.id === id)!;
      expect(Object.prototype.hasOwnProperty.call(event, 'trackId'), id).toBe(false);
    }
    expect(text).not.toContain('"trackId":0');

    // 导入到全新数据目录：省略状态保持不变（含重新打开磁盘数据）
    const target = new AppStore(tempDir());
    expect(target.importBackupJson(text).imported).toBe(true);
    const imported = target.listEvents();
    for (const id of ['evt-fire-scene', 'evt-helmet-no-track']) {
      expect(imported.find((item) => item.id === id), id).not.toHaveProperty('trackId');
    }
    const reopened = new AppStore(target.dataDir);
    for (const id of ['evt-fire-scene', 'evt-helmet-no-track']) {
      expect(reopened.listEvents().find((item) => item.id === id), id).not.toHaveProperty('trackId');
    }

    // 手工构造的备份：场景事件带 trackId 应在导入时省略；缺失 trackId 的人员事件不补 0
    const tampered = {
      ...bundle,
      events: [
        {
          id: 'evt-fire-imported',
          type: 'fire',
          severity: 'high',
          cameraId: 'cam-1',
          cameraName: '1 号工位',
          trackId: 7,
          startedAt: 9000,
          triggeredAt: 10000,
          title: '火焰',
          message: '检测到火焰',
          reviewStatus: 'open',
        },
        {
          id: 'evt-person-imported',
          type: 'helmet',
          severity: 'medium',
          cameraId: 'cam-1',
          cameraName: '1 号工位',
          startedAt: 9000,
          triggeredAt: 10000,
          title: '未佩戴安全帽',
          message: '请佩戴安全帽',
          reviewStatus: 'open',
        },
      ],
    };
    const target2 = new AppStore(tempDir());
    const result = target2.importBackupJson(JSON.stringify(tampered));
    expect(result.imported).toBe(true);
    const events2 = target2.listEvents();
    expect(events2.find((item) => item.id === 'evt-fire-imported')).not.toHaveProperty('trackId');
    expect(events2.find((item) => item.id === 'evt-person-imported')).not.toHaveProperty('trackId');
    const persisted = readFileSync(target2.eventsPath, 'utf8');
    expect(persisted).not.toContain('"trackId":0');
    expect(persisted).not.toContain('"trackId":7');
  });

  it('可选样本备份：includeSamples 往返恢复；samples: [] 可清空现有样本库', () => {
    const { dir, store, storage } = setup();
    seedEvent(store, 'evt-s', 1000, { snapshot: Buffer.from('s1'), clip: Buffer.from('c1') });
    expect(store.addSample('evt-s', '样本备注').saved).toBe(true);

    const backupPath = join(dir, 'full.json');
    expect(storage.exportBackup(backupPath, { includeSamples: true }).saved).toBe(true);
    const bundle = JSON.parse(readFileSync(backupPath, 'utf8')) as BackupBundle;
    expect(bundle.samples).toHaveLength(1);
    expect(bundle.samples![0].meta.eventId).toBe('evt-s');
    expect(bundle.samples![0].snapshotBase64).toBe(Buffer.from('s1').toString('base64'));
    expect(bundle.samples![0].clipBase64).toBe(Buffer.from('c1').toString('base64'));

    const cleared = storage.clearSamples();
    expect(cleared).toEqual({ cleared: true, removed: 1 });
    expect(storage.getSampleSummary().count).toBe(0);

    const restored = storage.importBackupFromFile(backupPath);
    expect(restored.imported).toBe(true);
    expect(storage.getSampleSummary().count).toBe(1);
    const restoredSamples = JSON.parse(storage.exportSamplesJson()).samples as Array<{
      meta: { eventId: string; note?: string };
      snapshotBase64?: string;
      clipBase64?: string;
    }>;
    expect(restoredSamples).toHaveLength(1);
    expect(restoredSamples[0].meta.eventId).toBe('evt-s');
    expect(restoredSamples[0].meta.note).toBe('样本备注');
    expect(restoredSamples[0].snapshotBase64).toBe(Buffer.from('s1').toString('base64'));
    expect(restoredSamples[0].clipBase64).toBe(Buffer.from('c1').toString('base64'));

    // 显式空样本列表：导入后清空样本库
    const emptySamples = JSON.parse(JSON.stringify({ ...bundle, samples: [] })) as BackupBundle;
    const importedEmpty = storage.importBackupFromJson(JSON.stringify(emptySamples));
    expect(importedEmpty.imported).toBe(true);
    expect(storage.getSampleSummary().count).toBe(0);
    expect(store.listEvents()).toHaveLength(1);
  });

  it('损坏/非法备份一律拒绝，且现有事件、媒体、配置、样本与审计保持不变', () => {
    const { dir, store, audit, storage } = setup();
    const cfg = createDefaultConfig();
    cfg.cameras[0].name = '原始工位';
    store.saveConfig(cfg);
    seedEvent(store, 'evt-keep', 1000, { snapshot: Buffer.from('keep-snap'), clip: Buffer.from('keep-clip') });
    expect(store.addSample('evt-keep', '原始样本').saved).toBe(true);
    audit.append('操作员', 'baseline', '基线审计');

    const eventsBefore = readFileSync(store.eventsPath, 'utf8');
    const configBefore = readFileSync(store.configPath, 'utf8');
    const auditBefore = readFileSync(audit.filePath, 'utf8');
    const eventIdsBefore = store.listEvents().map((e) => e.id);
    const sampleCountBefore = store.sampleSummary().count;
    const valid = store.buildBackupBundle({ includeSamples: true });
    const clone = (): any => JSON.parse(JSON.stringify(valid)) as any;

    const badCases: Array<{ name: string; json: string; expectError?: string }> = [];
    const addCase = (name: string, mutate: (bundle: any) => void, expectError?: string): void => {
      const bundle = clone();
      mutate(bundle);
      badCases.push({ name, json: JSON.stringify(bundle), ...(expectError ? { expectError } : {}) });
    };

    addCase('错误格式', (b) => { b.format = 'other-backup'; }, '格式');
    addCase('不支持的版本', (b) => { b.version = 99; }, '版本');
    addCase('缺少事件列表', (b) => { delete b.events; });
    addCase('事件类型非法', (b) => { b.events[0].type = 'not-a-rule'; });
    addCase('事件触发时间非法', (b) => { b.events[0].triggeredAt = 'yesterday'; });
    addCase('重复事件 ID', (b) => { b.events.push({ ...b.events[0] }); }, '重复');
    addCase('事件引用的快照缺失', (b) => { delete b.snapshots['evt-keep.jpg']; }, '缺失');
    addCase('快照 base64 损坏', (b) => { b.snapshots['evt-keep.jpg'] = '@@@not-base64@@@'; }, 'base64');
    addCase('快照文件名路径穿越', (b) => { b.snapshots['../evil.jpg'] = Buffer.from('x').toString('base64'); }, '文件名');
    addCase('事件引用非法文件名', (b) => { b.events[0].snapshotFile = '../evil.jpg'; }, '文件名');
    addCase('样本事件 ID 不一致', (b) => { b.samples[0].meta.eventId = 'evt-other'; }, '不一致');
    addCase('样本媒体缺失', (b) => { delete b.samples[0].snapshotBase64; delete b.samples[0].clipBase64; }, '缺少');
    addCase('样本 base64 损坏', (b) => { b.samples[0].clipBase64 = '***'; }, 'base64');

    // JSON 语法错误 / 空内容 / 文件不存在
    const syntax = storage.importBackupFromJson('{ this is not json');
    expect(syntax.imported).toBe(false);
    expect(syntax.error).toContain('JSON');
    expect(storage.importBackupFromJson('').imported).toBe(false);
    const missingFile = storage.importBackupFromFile(join(dir, 'does-not-exist.json'));
    expect(missingFile.imported).toBe(false);
    expect(missingFile.error).toBeTruthy();

    for (const item of badCases) {
      const result = storage.importBackupFromJson(item.json);
      expect(result.imported, item.name).toBe(false);
      expect(result.error, item.name).toBeTruthy();
      if (item.expectError) expect(result.error, item.name).toContain(item.expectError);
      // 每一次失败后都必须保持原数据（顺序执行，防止前面的失败留下半成品）
      expect(readFileSync(store.eventsPath, 'utf8'), item.name).toBe(eventsBefore);
      expect(readFileSync(store.configPath, 'utf8'), item.name).toBe(configBefore);
      expect(readFileSync(audit.filePath, 'utf8'), item.name).toBe(auditBefore);
      expect(store.listEvents().map((e) => e.id), item.name).toEqual(eventIdsBefore);
      expect(store.sampleSummary().count, item.name).toBe(sampleCountBefore);
      expect(existsSync(join(store.snapshotsDir, 'evt-keep.jpg')), item.name).toBe(true);
      expect(existsSync(join(store.clipsDir, 'evt-keep.webm')), item.name).toBe(true);
      expect(store.getEventClip('evt-keep'), item.name).not.toBeNull();
      expect(readdirSync(dir).filter((name) => name.startsWith('.import-')), item.name).toEqual([]);
    }
  });
});

describe('StorageService — 误报样本库', () => {
  it('加入/去重/元数据与媒体/导出/清空；清空不影响事件与快照片段', () => {
    const { store, storage } = setup();
    const snap1 = Buffer.from('snap-1');
    const clip1 = Buffer.from('clip-1');
    const snap2 = Buffer.from('snap-2');
    seedEvent(store, 'evt-1', 1000, { snapshot: snap1, clip: clip1 });
    seedEvent(store, 'evt-2', 2000, { snapshot: snap2, clip: null });
    store.addEvent(makeEvent({ id: 'evt-no-media', triggeredAt: 3000 }), undefined);

    const first = storage.addSample('evt-1', '误报：反光背心被遮挡', '李四');
    expect(first).toMatchObject({ saved: true, id: 'evt-1', count: 1 });
    const sampleDir = join(store.samplesDir, 'evt-1');
    expect(existsSync(join(sampleDir, 'meta.json'))).toBe(true);
    expect(existsSync(join(sampleDir, 'snapshot.jpg'))).toBe(true);
    expect(existsSync(join(sampleDir, 'clip.webm'))).toBe(true);
    expect(readFileSync(join(sampleDir, 'snapshot.jpg')).equals(snap1)).toBe(true);
    expect(readFileSync(join(sampleDir, 'clip.webm')).equals(clip1)).toBe(true);
    const meta = JSON.parse(readFileSync(join(sampleDir, 'meta.json'), 'utf8')) as {
      eventId: string;
      note?: string;
      actor?: string;
      files: { snapshot?: string; clip?: string };
      event: EventRecord;
    };
    expect(meta.eventId).toBe('evt-1');
    expect(meta.note).toBe('误报：反光背心被遮挡');
    expect(meta.actor).toBe('李四');
    expect(meta.files).toEqual({ snapshot: 'snapshot.jpg', clip: 'clip.webm' });
    expect(meta.event.id).toBe('evt-1');
    expect(meta.event.snapshotDataUrl).toBeUndefined();
    expect(store.listEvents().find((e) => e.id === 'evt-1')?.sampleSavedAt).toBeGreaterThan(0);

    // 重复采样去重：计数不变、原备注不被覆盖、不产生重复目录
    const duplicate = storage.addSample('evt-1', '重复加入');
    expect(duplicate).toMatchObject({ saved: true, id: 'evt-1', count: 1 });
    expect(JSON.parse(readFileSync(join(sampleDir, 'meta.json'), 'utf8')).note).toBe('误报：反光背心被遮挡');
    expect(readdirSync(store.samplesDir)).toEqual(['evt-1']);

    // 仅快照的样本
    const second = storage.addSample('evt-2');
    expect(second).toMatchObject({ saved: true, id: 'evt-2', count: 2 });
    const meta2 = JSON.parse(readFileSync(join(store.samplesDir, 'evt-2', 'meta.json'), 'utf8')) as {
      files: { snapshot?: string; clip?: string };
    };
    expect(meta2.files).toEqual({ snapshot: 'snapshot.jpg' });
    expect(existsSync(join(store.samplesDir, 'evt-2', 'clip.webm'))).toBe(false);

    const summary = storage.getSampleSummary();
    expect(summary.count).toBe(2);
    expect(summary.bytes).toBeGreaterThan(0);
    expect(summary.lastAt).toBeGreaterThan(0);

    // 无媒体 / 不存在事件
    const noMedia = storage.addSample('evt-no-media');
    expect(noMedia.saved).toBe(false);
    expect(noMedia.error).toContain('没有可保存');
    expect(noMedia.count).toBe(2);
    const missing = storage.addSample('evt-missing');
    expect(missing.saved).toBe(false);
    expect(missing.count).toBe(2);

    // 导出样本库（JSON 包：meta + 媒体 base64）
    const exportPath = join(store.dataDir, 'samples-export.json');
    const exported = storage.exportSamples(exportPath);
    expect(exported.saved).toBe(true);
    expect(exported.path).toBe(exportPath);
    const bundle = JSON.parse(readFileSync(exportPath, 'utf8')) as {
      format: string;
      version: number;
      exportedAt: number;
      samples: Array<{
        meta: { eventId: string; note?: string };
        snapshotBase64?: string;
        clipBase64?: string;
      }>;
    };
    expect(bundle.format).toBe(SAMPLES_FORMAT);
    expect(bundle.version).toBe(2);
    expect(bundle.exportedAt).toBeGreaterThan(0);
    expect(bundle.samples).toHaveLength(2);
    const e1 = bundle.samples.find((item) => item.meta.eventId === 'evt-1')!;
    expect(e1.meta.note).toBe('误报：反光背心被遮挡');
    expect(e1.snapshotBase64).toBe(snap1.toString('base64'));
    expect(e1.clipBase64).toBe(clip1.toString('base64'));
    const e2 = bundle.samples.find((item) => item.meta.eventId === 'evt-2')!;
    expect(e2.snapshotBase64).toBe(snap2.toString('base64'));
    expect(e2.clipBase64).toBeUndefined();

    // 清空样本库：只删样本，不动事件/快照/片段
    const cleared = storage.clearSamples();
    expect(cleared).toEqual({ cleared: true, removed: 2 });
    expect(store.sampleSummary().count).toBe(0);
    expect(readdirSync(store.samplesDir)).toEqual([]);
    expect(store.listEvents().find((e) => e.id === 'evt-1')?.sampleSavedAt).toBeUndefined();
    expect(existsSync(join(store.snapshotsDir, 'evt-1.jpg'))).toBe(true);
    expect(existsSync(join(store.clipsDir, 'evt-1.webm'))).toBe(true);
    expect(store.listEvents()).toHaveLength(3);

    // 清空后可重新采样
    expect(storage.addSample('evt-1').saved).toBe(true);
    expect(storage.getSampleSummary().count).toBe(1);
  });

  it('留存清理不删除样本库；样本可从已删除事件中独立导出', () => {
    const { store, storage } = setup();
    const now = 1_700_000_000_000;
    const day = 24 * 60 * 60 * 1000;
    seedEvent(store, 'evt-old', now - 10 * day, { snapshot: Buffer.from('old-snap'), clip: Buffer.from('old-clip') });
    expect(store.addSample('evt-old', '旧事件样本').saved).toBe(true);
    // 用极小容量强制删除事件
    const result = store.applyRetention({ now, days: 3650, maxBytes: 1 });
    expect(result.removedEvents).toBe(1);
    expect(store.listEvents()).toHaveLength(0);
    expect(store.sampleSummary().count).toBe(1);
    const bundle = store.buildSamplesBundle();
    expect(bundle.samples[0].snapshotBase64).toBe(Buffer.from('old-snap').toString('base64'));
    expect(bundle.samples[0].clipBase64).toBe(Buffer.from('old-clip').toString('base64'));
    // storage 的导出仍可用
    const path = join(store.dataDir, 'samples-after-retention.json');
    expect(storage.exportSamples(path).saved).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8')).samples).toHaveLength(1);
  });
});
