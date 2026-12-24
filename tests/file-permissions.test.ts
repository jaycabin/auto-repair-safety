import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  tightenDataPermissions,
} from '../src/main/filePermissions';

const tempDirs: string[] = [];

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'autorepair-perms-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 忽略测试清理失败 */
    }
  }
});

describe('Linux 数据目录隐私权限', () => {
  it('POSIX 下递归收紧目录/文件权限且保持幂等', () => {
    const root = makeRoot();
    const snapshots = join(root, 'snapshots');
    const config = join(root, 'config.json');
    const snapshot = join(snapshots, 'evt-1.jpg');
    mkdirSync(snapshots, { recursive: true });
    writeFileSync(config, '{"secret":"rtsp://user:pass@host"}');
    writeFileSync(snapshot, 'jpeg');
    if (process.platform === 'win32') {
      // Windows 使用 ACL，本函数按设计 no-op；Linux CI 会验证真实 mode。
      expect(tightenDataPermissions(root)).toMatchObject({ ok: true, changed: 0, errors: [] });
      return;
    }
    chmodSync(root, 0o755);
    chmodSync(snapshots, 0o755);
    chmodSync(config, 0o644);
    chmodSync(snapshot, 0o644);
    const first = tightenDataPermissions(root);
    expect(first.ok).toBe(true);
    expect(first.errors).toEqual([]);
    expect(statSync(root).mode & 0o777).toBe(PRIVATE_DIR_MODE);
    expect(statSync(snapshots).mode & 0o777).toBe(PRIVATE_DIR_MODE);
    expect(statSync(config).mode & 0o777).toBe(PRIVATE_FILE_MODE);
    expect(statSync(snapshot).mode & 0o777).toBe(PRIVATE_FILE_MODE);
    const second = tightenDataPermissions(root);
    expect(second).toMatchObject({ ok: true, changed: 0 });
  });

  it('不存在的数据目录返回成功且不创建任何内容', () => {
    const root = join(makeRoot(), 'not-created-yet');
    expect(tightenDataPermissions(root)).toMatchObject({ ok: true, changed: 0, errors: [] });
  });

  it('Windows 平台跳过 POSIX chmod', () => {
    const root = makeRoot();
    const file = join(root, 'config.json');
    writeFileSync(file, '{}');
    expect(tightenDataPermissions(root, 'win32')).toMatchObject({ ok: true, changed: 0, errors: [] });
  });
});
