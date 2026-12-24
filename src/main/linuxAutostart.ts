import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Ubuntu / freedesktop 开机自启。
 *
 * Windows 与 macOS 使用 Electron 的 `app.setLoginItemSettings`；Linux 上没有该能力，
 * 因此按 XDG Autostart 规范写入 `$XDG_CONFIG_HOME/autostart/auto-repair-guard.desktop`
 * （默认 `~/.config/autostart/`）。本模块只做纯文件操作，便于单元测试。
 */

export const LINUX_AUTOSTART_FILE = 'auto-repair-guard.desktop';
export const LINUX_AUTOSTART_MARKER = 'X-AutoRepairGuard-Managed=true';
const DEFAULT_NAME = '安修卫士';
const DEFAULT_NAME_EN = 'AutoRepairGuard';
const DEFAULT_COMMENT = '汽修场地人员安全检测与提醒';
const DEFAULT_COMMENT_EN = 'Workplace safety detection and reminders';

export interface LinuxAutostartOptions {
  /** 要写入 Exec 的可执行文件（deb 安装路径、AppImage 自身路径或开发时的 electron）。 */
  execPath: string;
  /** 附加启动参数（例如 AppImage 以 --no-sandbox 运行时的同参数）。 */
  args?: string[];
  /** 桌面条目显示名称。 */
  name?: string;
  /** 桌面条目注释。 */
  comment?: string;
  /** 覆盖 XDG_CONFIG_HOME / HOME，测试用；缺省读取 process.env。 */
  configHome?: string;
  env?: NodeJS.ProcessEnv;
}

export function linuxAutostartConfigHome(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir(),
): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return xdg;
  const home = env.HOME?.trim() || homeDir;
  return join(home, '.config');
}

export function linuxAutostartPath(options: Pick<LinuxAutostartOptions, 'configHome' | 'env'> = {}): string {
  const configHome = options.configHome || linuxAutostartConfigHome(options.env);
  return join(configHome, 'autostart', LINUX_AUTOSTART_FILE);
}

/**
 * 按 Desktop Entry 规范引用一个 Exec 参数。
 * 含空格、引号、Shell 保留字符或非 ASCII 时使用双引号；引号内转义 " ` $ \，
 * 并把 `%` 写成 `%%`（避免被当成字段码）。
 */
export function quoteDesktopExecArg(value: string): string {
  const safe = /^[A-Za-z0-9_@+=:,./-]+$/.test(value);
  if (safe) return value;
  const escaped = value
    .replace(/%/g, '%%')
    .replace(/(["`$\\])/g, '\\$1');
  return `"${escaped}"`;
}

export function buildLinuxAutostartDesktop(options: LinuxAutostartOptions): string {
  const name = options.name?.trim() || DEFAULT_NAME;
  const comment = options.comment?.trim() || DEFAULT_COMMENT;
  const exec = [options.execPath, ...(options.args ?? [])].map(quoteDesktopExecArg).join(' ');
  return [
    '# Managed by AutoRepairGuard / 安修卫士. Disabling the setting in the app removes this file.',
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    `Name=${name}`,
    `Name[en]=${DEFAULT_NAME_EN}`,
    `Comment=${comment}`,
    `Comment[en]=${DEFAULT_COMMENT_EN}`,
    `Exec=${exec}`,
    'Icon=auto-repair-guard',
    'Terminal=false',
    'Categories=Utility;',
    'NoDisplay=false',
    'Hidden=false',
    'StartupNotify=false',
    LINUX_AUTOSTART_MARKER,
    'X-GNOME-Autostart-enabled=true',
    'X-KDE-autostart-after=panel',
    '',
  ].join('\n');
}

export interface LinuxAutostartResult {
  ok: boolean;
  path: string;
  changed?: boolean;
  error?: string;
}

/** 写入或删除当前用户的开机自启条目；幂等，不抛出异常。 */
export function applyLinuxAutostart(
  enabled: boolean,
  options: LinuxAutostartOptions,
): LinuxAutostartResult {
  const path = linuxAutostartPath(options);
  try {
    if (!enabled) {
      if (existsSync(path)) rmSync(path, { force: true });
      return { ok: true, path, changed: false };
    }
    const content = buildLinuxAutostartDesktop(options);
    if (existsSync(path) && readFileSync(path, 'utf8') === content) {
      return { ok: true, path, changed: false };
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { encoding: 'utf8', mode: 0o644 });
    return { ok: true, path, changed: true };
  } catch (error) {
    return {
      ok: false,
      path,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
