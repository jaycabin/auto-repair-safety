import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LINUX_AUTOSTART_FILE,
  LINUX_AUTOSTART_MARKER,
  applyLinuxAutostart,
  buildLinuxAutostartDesktop,
  linuxAutostartConfigHome,
  linuxAutostartPath,
  quoteDesktopExecArg,
} from '../src/main/linuxAutostart';

const temps: string[] = [];
function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arg-autostart-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Ubuntu XDG 开机自启', () => {
  it('读取 XDG_CONFIG_HOME，否则回退 ~/.config', () => {
    expect(linuxAutostartConfigHome({ XDG_CONFIG_HOME: '/tmp/xdg' }, '/home/u')).toBe('/tmp/xdg');
    expect(linuxAutostartConfigHome({ HOME: '/home/u' }, '/fallback')).toBe('/home/u/.config');
    expect(linuxAutostartConfigHome({}, '/home/u')).toBe('/home/u/.config');
    expect(linuxAutostartPath({ configHome: '/tmp/xdg' })).toBe(
      '/tmp/xdg/autostart/auto-repair-guard.desktop',
    );
  });

  it('按 Desktop Entry 规则引用 Exec 参数', () => {
    expect(quoteDesktopExecArg('/opt/安修卫士/auto-repair-guard')).toBe(
      '"/opt/安修卫士/auto-repair-guard"',
    );
    expect(quoteDesktopExecArg('/home/u/My Apps/AutoRepairGuard.AppImage')).toBe(
      '"/home/u/My Apps/AutoRepairGuard.AppImage"',
    );
    expect(quoteDesktopExecArg('--no-sandbox')).toBe('--no-sandbox');
    expect(quoteDesktopExecArg('/tmp/a"b$c%d')).toBe('"/tmp/a\\"b\\$c%%d"');
  });

  it('生成包含中文名称、图标与托管标记的桌面条目', () => {
    const content = buildLinuxAutostartDesktop({
      execPath: '/opt/安修卫士/auto-repair-guard',
      args: ['--no-sandbox'],
    });
    expect(content).toContain('[Desktop Entry]');
    expect(content).toContain('Type=Application');
    expect(content).toContain('Name=安修卫士');
    expect(content).toContain('Name[en]=AutoRepairGuard');
    expect(content).toContain('Exec="/opt/安修卫士/auto-repair-guard" --no-sandbox');
    expect(content).toContain('Icon=auto-repair-guard');
    expect(content).toContain('Terminal=false');
    expect(content).toContain('Categories=Utility;');
    expect(content).toContain(LINUX_AUTOSTART_MARKER);
    expect(content).toContain('X-GNOME-Autostart-enabled=true');
  });

  it('启用时写入配置文件，重复启用保持幂等', () => {
    const configHome = tempHome();
    const options = { execPath: '/home/u/Apps/AutoRepairGuard.AppImage', configHome };
    const first = applyLinuxAutostart(true, options);
    expect(first.ok).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.path).toBe(join(configHome, 'autostart', LINUX_AUTOSTART_FILE));
    const content = readFileSync(first.path, 'utf8');
    expect(content).toContain('Name=安修卫士');
    expect(content).toContain('Exec=/home/u/Apps/AutoRepairGuard.AppImage');
    expect(existsSync(first.path)).toBe(true);

    const second = applyLinuxAutostart(true, options);
    expect(second.ok).toBe(true);
    expect(second.changed).toBe(false);
  });

  it('禁用时删除自启条目，重复禁用不报错', () => {
    const configHome = tempHome();
    const options = { execPath: '/opt/安修卫士/auto-repair-guard', configHome };
    applyLinuxAutostart(true, options);
    const file = join(configHome, 'autostart', LINUX_AUTOSTART_FILE);
    expect(existsSync(file)).toBe(true);
    expect(applyLinuxAutostart(false, options).ok).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(applyLinuxAutostart(false, options).ok).toBe(true);
  });

  it('路径不可写时返回错误而不是抛出', () => {
    const configHome = join(tempHome(), 'blocked');
    // 让 configHome 本身成为一个文件，mkdirSync 因而失败。
    writeFileSync(configHome, 'x');
    const result = applyLinuxAutostart(true, {
      execPath: '/opt/安修卫士/auto-repair-guard',
      configHome,
    });
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });
});
