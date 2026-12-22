import type { AutoRepairApi } from '../shared/types';
import { createMockApi, type MockAutoRepairApi } from './mock/mockApi';

export interface ApiHandle {
  api: AutoRepairApi;
  /** 仅在真实 Electron 环境中为 false；浏览器（无 window.autoRepairAPI）为 true */
  isDemo: boolean;
  mock: MockAutoRepairApi | null;
}

let cached: ApiHandle | null = null;

/**
 * 选择实际使用的 API：
 * - 真实 Electron：preload 通过 contextBridge 暴露 window.autoRepairAPI，必须走真实 IPC；
 * - 浏览器演示：没有 window.autoRepairAPI 时自动启用内置 mock，并标记 isDemo 供界面显著提示。
 */
export function getApi(): ApiHandle {
  if (cached) return cached;
  const real = typeof window !== 'undefined' ? window.autoRepairAPI : undefined;
  if (real) {
    cached = { api: real, isDemo: false, mock: null };
    return cached;
  }
  const mock = createMockApi();
  cached = { api: mock, isDemo: true, mock };
  return cached;
}
