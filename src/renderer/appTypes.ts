export type PageKey = 'overview' | 'live' | 'events' | 'reports' | 'rules' | 'settings';

export type ToastKind = 'success' | 'error' | 'info';

export interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

export const PAGE_KEYS: PageKey[] = ['overview', 'live', 'events', 'reports', 'rules', 'settings'];

export const PAGE_META: Record<PageKey, { label: string; title: string; hash: string }> = {
  overview: { label: '总览', title: '值班总览', hash: 'overview' },
  live: { label: '实时画面', title: '实时画面', hash: 'live' },
  events: { label: '事件中心', title: '事件中心', hash: 'events' },
  reports: { label: '报表', title: '统计报表', hash: 'reports' },
  rules: { label: '规则与区域', title: '规则与区域', hash: 'rules' },
  settings: { label: '系统设置', title: '系统设置', hash: 'settings' },
};
