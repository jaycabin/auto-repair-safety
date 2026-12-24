import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyLinuxAutostart,
  buildLinuxAutostartEntry,
  escapeDesktopExecArg,
  getLinuxAutostartPath,
  getXdgConfigHome,
} from '../src/main/linuxDesktop';
import { APP_ID, APP_NAME } from '../src/shared/defaults';

const tempDirs: string[] = [];

function makeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'autorepair-linux-desktop-'));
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

describe('Ubuntu XDG 开机自启', () => {
  it('桌面应用标识与 package.json 的 desktopName 一致', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { desktopName?: string };
    expect(pkg.desktopName).toBe(APP_ID);
  });

  it('XDG_CONFIG_HOME 绝对路径生效，空值或相对路径回退到 ~/.config', () => {
    expect(getXdgConfigHome({ XDG_CONFIG_HOME: '/tmp/xdg' }, '/home/u')).toBe('/tmp/xdg');
    expect(getXdgConfigHome({}, '/home/u')).toBe(join('/home/u', '.config'));
    expect(getXdgConfigHome({ XDG_CONFIG_HOME: 'relative' }, '/home/u')).toBe(join('/home/u', '.config'));
  });

  it('Exec 参数转义空格、中文、引号、反斜杠、百分号与 shell 元字符', () => {
    const arg = '/opt/安修 卫士/"quoted"\\$`bin`100%';
    const escaped = escapeDesktopExecArg(arg);
    expect(escaped.startsWith('"')).toBe(true);
    expect(escaped.endsWith('"')).toBe(true);
    expect(escaped).toContain('\\"');
    expect(escaped).toContain('\\$');
    expect(escaped).toContain('\\`');
    expect(escaped).toContain('100%%');
    // 不允许换行进入 Exec 行
    const entry = buildLinuxAutostartEntry({
      appName: APP_NAME,
      desktopName: APP_ID,
      execPath: '/opt/My App/app',
      args: ['--ozone-platform=x11'],
    });
    expect(entry).toContain('Exec="/opt/My App/app" "--ozone-platform=x11"');
    expect(entry).toContain(`Name=${APP_NAME}`);
    expect(entry).toContain('X-GNOME-Autostart-enabled=true');
  });

  it('创建、幂等更新、关闭后移除 autostart 文件', () => {
    const home = makeHome();
    const opts = {
      enabled: true,
      desktopName: APP_ID,
      execPath: '/opt/AutoRepair Guard/auto-repair-guard',
      args: ['--ozone-platform=x11'],
      appName: APP_NAME,
      env: {},
      home,
    };
    const first = applyLinuxAutostart(opts);
    expect(first.ok).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.path).toBe(getLinuxAutostartPath(APP_ID, {}, home));
    expect(existsSync(first.path)).toBe(true);
    expect(readFileSync(first.path, 'utf8')).toContain('Exec="/opt/AutoRepair Guard/auto-repair-guard"');
    const second = applyLinuxAutostart(opts);
    expect(second).toMatchObject({ ok: true, changed: false });
    const removed = applyLinuxAutostart({ ...opts, enabled: false });
    expect(removed).toMatchObject({ ok: true, changed: true });
    expect(existsSync(first.path)).toBe(false);
    const removedAgain = applyLinuxAutostart({ ...opts, enabled: false });
    expect(removedAgain).toMatchObject({ ok: true, changed: false });
  });

  it('非法 desktopName 或空可执行文件返回失败而不是假装成功', () => {
    const home = makeHome();
    expect(applyLinuxAutostart({ enabled: true, desktopName: '../evil', execPath: '/bin/true', appName: APP_NAME, env: {}, home }).ok).toBe(false);
    expect(applyLinuxAutostart({ enabled: true, desktopName: APP_ID, execPath: '  ', appName: APP_NAME, env: {}, home }).ok).toBe(false);
  });
});
