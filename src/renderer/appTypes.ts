export type PageKey = 'live' | 'events' | 'rules' | 'settings';

export type ToastKind = 'success' | 'error' | 'info';

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

export const PAGE_KEYS: PageKey[] = ['live', 'events', 'rules', 'settings'];

export const PAGE_META: Record<PageKey, { label: string; title: string; hash: string }> = {
  live: { label: '实时监控', title: '实时监控', hash: 'live' },
  events: { label: '事件中心', title: '事件中心', hash: 'events' },
  rules: { label: '规则与区域', title: '规则与区域', hash: 'rules' },
  settings: { label: '系统设置', title: '系统设置', hash: 'settings' },
};
