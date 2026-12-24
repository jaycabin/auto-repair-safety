import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Ubuntu / XDG 桌面集成辅助：
 * - Electron 的 setLoginItemSettings 仅在 macOS/Windows 生效，Linux 使用
 *   ~/.config/autostart/<desktopName>.desktop（或 $XDG_CONFIG_HOME 下的等价路径）。
 * - 这里只做纯 Node 的文件与桌面条目生成，便于在 Windows/CI 单测，不依赖 Electron。
 */

export interface LinuxAutostartOptions {
  enabled: boolean;
  /** 与 app.setDesktopName / package.json desktopName 相同的 app id。 */
  desktopName: string;
  /** 已安装 deb 时为 process.execPath；AppImage 时为经过解析的 APPIMAGE 路径。 */
  execPath: string;
  args?: readonly string[];
  appName: string;
  comment?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

export interface LinuxAutostartResult {
  ok: boolean;
  path: string;
  changed: boolean;
  error?: string;
}

export function getXdgConfigHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const configured = env.XDG_CONFIG_HOME?.trim();
  // XDG 规范要求绝对路径；相对/空值按未设置处理，回退到 ~/.config。
  if (configured && configured.startsWith('/')) return configured;
  return join(home, '.config');
}

function safeDesktopName(desktopName: string): string {
  const base = desktopName.trim().replace(/\.desktop$/i, '');
  if (!base || base === '.' || base === '..' || base.includes('/') || base.includes('\\') || base.includes('\0')) {
    throw new Error('无效的桌面应用标识 desktopName');
  }
  return base;
}

export function getLinuxAutostartPath(
  desktopName: string,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return join(getXdgConfigHome(env, home), 'autostart', `${safeDesktopName(desktopName)}.desktop`);
}

/** 转义 freedesktop Desktop Entry 的 string/localestring 值。 */
export function escapeDesktopEntryValue(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

/** 转义 desktop 文件 Exec 的一个参数；完整路径含空格、中文、引号时都必须安全。 */
export function escapeDesktopExecArg(arg: string): string {
  const escaped = arg
    .replace(/%/g, '%%')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/`/g, '\\`')
    .replace(/\$/g, '\\$');
  return `"${escaped}"`;
}

export function buildLinuxAutostartEntry(options: {
  appName: string;
  desktopName: string;
  execPath: string;
  args?: readonly string[];
  comment?: string;
}): string {
  if (!options.execPath.trim()) throw new Error('缺少应用可执行文件路径');
  safeDesktopName(options.desktopName);
  const argv = [options.execPath, ...(options.args ?? [])];
  const exec = argv.map((arg) => escapeDesktopExecArg(arg)).join(' ');
  const comment = options.comment ?? '汽修/检测场地人员安全智能检测与提醒系统';
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${escapeDesktopEntryValue(options.appName)}`,
    `Comment=${escapeDesktopEntryValue(comment)}`,
    `Exec=${exec}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ];
  return lines.join('\n');
}

/**
 * 创建或移除登录自启条目。失败不抛出，返回明确结果；应用层只记录失败，
 * 不伪装成自启成功。
 */
export function applyLinuxAutostart(options: LinuxAutostartOptions): LinuxAutostartResult {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  let path = '';
  try {
    path = getLinuxAutostartPath(options.desktopName, env, home);
    if (!options.enabled) {
      const existed = existsSync(path);
      if (existed) rmSync(path, { force: true });
      return { ok: true, path, changed: existed };
    }
    const content = buildLinuxAutostartEntry({
      appName: options.appName,
      desktopName: options.desktopName,
      execPath: options.execPath,
      args: options.args,
      comment: options.comment,
    });
    const dir = dirname(path);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (existsSync(path)) {
      try {
        if (readFileSync(path, 'utf8') === content) return { ok: true, path, changed: false };
      } catch {
        /* 文件不可读时重写；不隐藏最终写入失败 */
      }
    }
    const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
    try {
      writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 });
      renameSync(temp, path);
      return { ok: true, path, changed: true };
    } catch (error) {
      try {
        rmSync(temp, { force: true });
      } catch {
        /* 清理失败不覆盖原始错误 */
      }
      throw error;
    }
  } catch (error) {
    return {
      ok: false,
      path,
      changed: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
