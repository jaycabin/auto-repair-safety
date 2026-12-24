import { RULE_META } from '../../shared/defaults';
import type {
  EventRecord,
  ReviewStatus,
  RuleEngine,
  RuleKey,
  RuleScope,
  Severity,
  ZoneKind,
} from '../../shared/types';

export const SEVERITY_RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1 };

export const SEVERITY_LABEL: Record<Severity, string> = {
  high: '高优先级',
  medium: '中优先级',
  low: '低优先级',
};

export const SEVERITY_SHORT: Record<Severity, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

export const REVIEW_LABEL: Record<ReviewStatus, string> = {
  open: '待处理',
  confirmed: '已确认',
  false_positive: '误报',
};

export const ZONE_KIND_LABEL: Record<ZoneKind, string> = {
  restricted: '禁区',
  undercar: '车下作业区',
};

export const RULE_TYPE_LABEL: Record<RuleKey, string> = {
  helmet: '安全帽',
  vest: '反光背心',
  fall: '疑似跌倒',
  phone: '使用手机',
  zone: '禁区闯入',
  running: '作业区奔跑',
  sleeping: '疑似睡岗',
  climbing: '疑似攀爬',
  smoking: '疑似吸烟',
  goggles: '护目镜',
  gloves: '防护手套',
  mask: '口罩',
  occupancy: '人数超限',
  vehicle: '车辆接近',
  fire: '火焰',
  smoke: '烟雾',
};

/** 规则触发引擎的中文说明（规则页、事件详情与报表共用） */
export const RULE_ENGINE_LABEL: Record<RuleEngine, string> = {
  model: '模型检测',
  heuristic: '启发式',
  rule: '计数/几何规则',
};

/** 规则事件作用域说明：scene 级事件不携带 trackId */
export const RULE_SCOPE_LABEL: Record<RuleScope, string> = {
  person: '人员级',
  scene: '场景级',
};

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatShortDateTime(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatBytes(bytes: number): string {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function fmtAuditTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const date =
    d.getFullYear() === now.getFullYear()
      ? `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
      : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return `${date} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatDateStamp(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

export function isSameDay(a: number, b: number): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

export function isToday(ts: number): boolean {
  return isSameDay(ts, Date.now());
}

export function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clamp01(value: number): number {
  return clamp(Number.isFinite(value) ? value : 0, 0, 1);
}

export function ruleMeta(type: RuleKey) {
  return RULE_META[type] ?? RULE_META.helmet;
}

export function eventTitle(event: EventRecord): string {
  return event.title || ruleMeta(event.type).label;
}

export function eventMessage(event: EventRecord): string {
  return event.message || ruleMeta(event.type).speech;
}

export function friendlyError(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object' && 'message' in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === 'string' && msg) return msg;
  }
  return fallback;
}

/** 让浏览器/Electron 在无法解码摄像头或文件时给出可理解的中文错误 */
export function describeMediaError(error: unknown): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return '摄像头权限被拒绝。请在系统隐私设置中允许本应用使用摄像头后重试。';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return '未检测到可用的摄像头设备。可改用本地视频或 RTSP 源。';
      case 'NotReadableError':
      case 'TrackStartError':
        return '摄像头被其他程序占用或无法读取，请关闭占用程序后重试。';
      case 'OverconstrainedError':
        return '所选摄像头不满足采集参数，请更换设备后重试。';
      case 'AbortError':
        return '启动摄像头被中断，请重试。';
      default:
        return `摄像头启动失败（${error.name}）：${error.message || '未知错误'}`;
    }
  }
  return friendlyError(error, '视频源启动失败，请检查设备或输入后重试');
}

/**
 * 生成可被 Excel 直接打开的中文 CSV（带 UTF-8 BOM）。
 * 字段顺序与事件中心导出说明一致。
 */
export function buildEventsCsv(events: EventRecord[]): string {
  const header = [
    '序号',
    '事件ID',
    '触发时间',
    '开始时间',
    '摄像头',
    '规则类型',
    '严重级别',
    '复核状态',
    '标题',
    '提醒内容',
    '人员编号',
    '置信度',
    '所属区域',
    '复核备注',
    '快照文件',
  ];
  const rows = events.map((event, index) => {
    const meta = event.meta ?? {};
    const zoneName = typeof meta.zoneName === 'string' ? meta.zoneName : '';
    const confidence =
      typeof meta.confidence === 'number' ? `${Math.round(meta.confidence * 100)}%` : '';
    return [
      String(index + 1),
      event.id,
      formatDateTime(event.triggeredAt),
      formatDateTime(event.startedAt),
      event.cameraName || event.cameraId,
      RULE_TYPE_LABEL[event.type] ?? event.type,
      SEVERITY_LABEL[event.severity] ?? event.severity,
      REVIEW_LABEL[event.reviewStatus] ?? event.reviewStatus,
      eventTitle(event),
      eventMessage(event),
      String(event.trackId ?? ''),
      confidence,
      zoneName,
      event.reviewNote ?? '',
      event.snapshotFile ?? '',
    ];
  });
  const lines = [header, ...rows].map((cols) => cols.map(csvEscape).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function csvEscape(value: unknown): string {
  const text = value == null ? '' : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
