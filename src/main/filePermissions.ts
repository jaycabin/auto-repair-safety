import { chmodSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Linux 数据目录隐私基线：Windows 的 %APPDATA% 由用户 ACL 保护，而 Linux 的
 * 默认 umask 可能让含 RTSP/Webhook 凭据的配置和事件快照对同机其他用户可读。
 * 这里只处理普通文件/目录，不跟随符号链接，避免越界修改。
 */

export const PRIVATE_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

export interface TightenPermissionsResult {
  ok: boolean;
  changed: number;
  errors: string[];
}

export function tightenDataPermissions(root: string, platform: NodeJS.Platform = process.platform): TightenPermissionsResult {
  const result: TightenPermissionsResult = { ok: true, changed: 0, errors: [] };
  // Windows 使用用户 ACL，POSIX mode 在此无意义；不要改变 Windows 安装的行为。
  if (platform === 'win32') return result;
  const visit = (path: string, isDirectory: boolean): void => {
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) return;
      if (isDirectory && stat.isDirectory()) {
        if ((stat.mode & 0o777) !== PRIVATE_DIR_MODE) {
          chmodSync(path, PRIVATE_DIR_MODE);
          result.changed += 1;
        }
        for (const entry of readdirSync(path, { withFileTypes: true })) {
          // 不把软链接当成文件 chmod，防止修改链接目标。
          if (entry.isSymbolicLink()) continue;
          visit(join(path, entry.name), entry.isDirectory());
        }
      } else if (stat.isFile()) {
        if ((stat.mode & 0o777) !== PRIVATE_FILE_MODE) {
          chmodSync(path, PRIVATE_FILE_MODE);
          result.changed += 1;
        }
      }
    } catch (error) {
      result.ok = false;
      result.errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  try {
    const stat = lstatSync(root);
    if (!stat.isDirectory()) {
      return { ok: false, changed: 0, errors: [`${root}: 数据目录不是目录`] };
    }
    visit(root, true);
    if (result.errors.length > 0) result.ok = false;
    return result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result;
    return {
      ok: false,
      changed: 0,
      errors: [`${root}: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
}
