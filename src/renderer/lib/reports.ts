import { RULE_KEYS, RULE_META } from '../../shared/defaults';
import type { EventRecord, ReviewStatus, RuleKey, Severity } from '../../shared/types';
import { REVIEW_LABEL, csvEscape, formatDateTime } from './format';

/* ------------------------------------------------------------------ */
/* 本地日期 / 日期区间                                                 */
/* ------------------------------------------------------------------ */

export const DAY_MS = 86_400_000;

export const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地时间当日 00:00:00.000 的时间戳 */
export function startOfLocalDay(input: number | Date): number {
  const date = new Date(input);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** 本地时间当日 23:59:59.999 的时间戳 */
export function endOfLocalDay(input: number | Date): number {
  const date = new Date(input);
  date.setHours(23, 59, 59, 999);
  return date.getTime();
}

/** 以本地日历加/减天数（跨夏令时仍保持本地零点） */
export function addLocalDays(input: number | Date, days: number): number {
  const date = new Date(startOfLocalDay(input));
  date.setDate(date.getDate() + days);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** 本地日期 → `YYYY-MM-DD` */
export function toDateInput(input: number | Date): string {
  const date = new Date(input);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** `YYYY-MM-DD` → 本地当日 00:00:00.000；非法输入返回 null */
export function parseDateInput(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date.getTime();
}

/**
 * 把两个日期输入（含首尾）解析为时间戳范围；from > to 时自动交换。
 * 单边缺失表示该侧不设限。
 */
export function resolveDateRange(
  fromDate?: string | null,
  toDate?: string | null,
): { start: number | null; end: number | null } {
  let from = parseDateInput(fromDate);
  let to = parseDateInput(toDate);
  if (from != null && to != null && from > to) {
    const swap = from;
    from = to;
    to = swap;
  }
  return {
    start: from != null ? startOfLocalDay(from) : null,
    end: to != null ? endOfLocalDay(to) : null,
  };
}

/** 事件列表筛选条件；空字符串 / 'all' / undefined 均表示不限制 */
export interface EventFilter {
  query?: string;
  /** YYYY-MM-DD，本地日期，含当天 */
  fromDate?: string;
  /** YYYY-MM-DD，本地日期，含当天 */
  toDate?: string;
  /** 'all' 或 cameraId */
  cameraId?: string;
  type?: RuleKey | 'all';
  status?: ReviewStatus | 'all';
}

export function sortEventsByTimeDesc(events: EventRecord[]): EventRecord[] {
  return [...events].sort((a, b) => b.triggeredAt - a.triggeredAt);
}

function buildSearchText(event: EventRecord): string {
  const meta = event.meta ?? {};
  const zoneName = typeof meta.zoneName === 'string' ? meta.zoneName : '';
  const rule = RULE_META[event.type];
  // 场景级事件（occupancy/fire/smoke）没有人员编号，不生成 "#undefined" 之类的搜索词
  const trackSearch =
    typeof event.trackId === 'number' &&
    Number.isFinite(event.trackId) &&
    rule?.scope !== 'scene'
      ? [`#${event.trackId}`, String(event.trackId)]
      : [];
  return [
    event.id,
    event.title,
    event.message,
    event.detail ?? '',
    event.cameraName ?? '',
    event.cameraId ?? '',
    ...trackSearch,
    event.reviewNote ?? '',
    zoneName,
    rule?.label ?? '',
    rule?.shortLabel ?? '',
  ]
    .join('\n')
    .toLowerCase();
}

export function eventMatchesQuery(event: EventRecord, query: string): boolean {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = buildSearchText(event);
  return tokens.every((token) => haystack.includes(token));
}

function normalizeType(value: EventFilter['type']): RuleKey | 'all' {
  return value && value !== 'all' ? value : 'all';
}

function normalizeStatus(value: EventFilter['status']): ReviewStatus | 'all' {
  return value && value !== 'all' ? value : 'all';
}

function normalizeCamera(value: string | undefined): string | undefined {
  return value && value !== 'all' ? value : undefined;
}

/**
 * 组合筛选（搜索 / 日期 / 摄像头 / 规则 / 状态）。保持输入顺序。
 * 批量操作前可用同一函数取得“可见事件”，确保不会改到筛选外的记录。
 */
export function filterEvents(events: EventRecord[], filter: EventFilter): EventRecord[] {
  const { start, end } = resolveDateRange(filter.fromDate, filter.toDate);
  const query = (filter.query ?? '').trim();
  const type = normalizeType(filter.type);
  const status = normalizeStatus(filter.status);
  const cameraId = normalizeCamera(filter.cameraId);
  return events.filter((event) => {
    if (start != null && event.triggeredAt < start) return false;
    if (end != null && event.triggeredAt > end) return false;
    if (type !== 'all' && event.type !== type) return false;
    if (status !== 'all' && event.reviewStatus !== status) return false;
    if (cameraId && event.cameraId !== cameraId) return false;
    if (query && !eventMatchesQuery(event, query)) return false;
    return true;
  });
}

export function isEventFilterActive(filter: EventFilter): boolean {
  return Boolean(
    (filter.query ?? '').trim() ||
      filter.fromDate ||
      filter.toDate ||
      normalizeCamera(filter.cameraId) ||
      normalizeType(filter.type) !== 'all' ||
      normalizeStatus(filter.status) !== 'all',
  );
}

export function countByRule(events: EventRecord[]): Record<RuleKey, number> {
  const counts = {} as Record<RuleKey, number>;
  for (const key of RULE_KEYS) counts[key] = 0;
  for (const event of events) {
    if (event.type in counts) counts[event.type] += 1;
  }
  return counts;
}

export function countByStatus(events: EventRecord[]): Record<ReviewStatus, number> {
  const counts: Record<ReviewStatus, number> = { open: 0, confirmed: 0, false_positive: 0 };
  for (const event of events) {
    if (event.reviewStatus in counts) counts[event.reviewStatus] += 1;
  }
  return counts;
}

export interface CameraOption {
  id: string;
  label: string;
  count: number;
}

/** 摄像头/工位筛选选项；名称取该工位最近一条非空 cameraName */
export function getCameraOptions(events: EventRecord[]): CameraOption[] {
  const sorted = sortEventsByTimeDesc(events);
  const map = new Map<string, CameraOption>();
  for (const event of sorted) {
    const id = event.cameraId || 'unknown';
    const name = (event.cameraName ?? '').trim();
    const existing = map.get(id);
    if (!existing) {
      map.set(id, { id, label: name || event.cameraId || '未知工位', count: 1 });
    } else {
      existing.count += 1;
      if (name && (existing.label === id || existing.label === event.cameraId || existing.label === '未知工位')) {
        existing.label = name;
      }
    }
  }
  return [...map.values()].sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-Hans-CN'),
  );
}

export interface FilterSuggestion {
  key: 'query' | 'type' | 'status' | 'camera' | 'date';
  /** 被移除的筛选，例如 `类型：未佩戴安全帽` */
  label: string;
  /** 移除该项后剩余的事件数 */
  count: number;
}

/**
 * 空结果时的“放宽筛选”建议（Lucian #092）：逐个去掉当前筛选并计算剩余条数，
 * 供界面直接提供可点击的放宽按钮。
 */
export function getFilterSuggestions(events: EventRecord[], filter: EventFilter): FilterSuggestion[] {
  const out: FilterSuggestion[] = [];
  const query = (filter.query ?? '').trim();
  if (query) {
    out.push({
      key: 'query',
      label: `搜索：${query}`,
      count: filterEvents(events, { ...filter, query: '' }).length,
    });
  }
  const type = normalizeType(filter.type);
  if (type !== 'all') {
    out.push({
      key: 'type',
      label: `类型：${RULE_META[type].label}`,
      count: filterEvents(events, { ...filter, type: 'all' }).length,
    });
  }
  const status = normalizeStatus(filter.status);
  if (status !== 'all') {
    out.push({
      key: 'status',
      label: `状态：${REVIEW_LABEL[status]}`,
      count: filterEvents(events, { ...filter, status: 'all' }).length,
    });
  }
  const cameraId = normalizeCamera(filter.cameraId);
  if (cameraId) {
    const camera = getCameraOptions(events).find((option) => option.id === cameraId);
    out.push({
      key: 'camera',
      label: `摄像头：${camera?.label ?? cameraId}`,
      count: filterEvents(events, { ...filter, cameraId: 'all' }).length,
    });
  }
  if (filter.fromDate || filter.toDate) {
    const label =
      filter.fromDate && filter.toDate
        ? `日期：${filter.fromDate} – ${filter.toDate}`
        : filter.fromDate
          ? `日期：自 ${filter.fromDate}`
          : `日期：至 ${filter.toDate}`;
    out.push({
      key: 'date',
      label,
      count: filterEvents(events, { ...filter, fromDate: '', toDate: '' }).length,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 报表：日 / 周 / 自定义区间                                           */
/* ------------------------------------------------------------------ */

export type ReportPeriod = 'today' | 'week' | 'custom';

export interface ReportPeriodInput {
  period: ReportPeriod;
  /** 注入“现在”，测试可固定时间 */
  now?: number;
  /** 自定义区间（YYYY-MM-DD，本地日期，含首尾） */
  fromDate?: string;
  toDate?: string;
  /** 周起始：0=周日，1=周一；默认周一 */
  weekStartsOn?: 0 | 1;
}

export interface ReportRange {
  period: ReportPeriod;
  periodLabel: string;
  /** 含首（本地零点） */
  start: number;
  /** 含尾（本地当日 23:59:59.999） */
  end: number;
  fromDate: string;
  toDate: string;
  dayCount: number;
  /** 展示用区间文案 */
  rangeText: string;
}

function startOfLocalWeek(input: number | Date, weekStartsOn: 0 | 1): number {
  const base = new Date(startOfLocalDay(input));
  const offset = (base.getDay() - weekStartsOn + 7) % 7;
  base.setDate(base.getDate() - offset);
  base.setHours(0, 0, 0, 0);
  return base.getTime();
}

/** 自定义区间默认值：含今天在内的最近 7 天 */
export function defaultCustomRange(now: number = Date.now()): { fromDate: string; toDate: string } {
  return {
    fromDate: toDateInput(addLocalDays(now, -6)),
    toDate: toDateInput(now),
  };
}

function countDaysInclusive(start: number, end: number): number {
  let count = 0;
  const cursor = new Date(startOfLocalDay(start));
  const last = startOfLocalDay(end);
  while (cursor.getTime() <= last) {
    count += 1;
    cursor.setDate(cursor.getDate() + 1);
    cursor.setHours(0, 0, 0, 0);
  }
  return count;
}

/**
 * 解析报表区间：
 * - 今日：本地自然日
 * - 本周：周一 00:00 至周日 23:59:59.999（可用 weekStartsOn 调整）
 * - 自定义：含首尾的本地自然日；非法/缺失时回退到最近 7 天以保证报表始终有界
 */
export function resolveReportRange(input: ReportPeriodInput): ReportRange {
  const now = input.now ?? Date.now();
  if (input.period === 'today') {
    const start = startOfLocalDay(now);
    const end = endOfLocalDay(start);
    const date = toDateInput(start);
    return {
      period: 'today',
      periodLabel: '今日',
      start,
      end,
      fromDate: date,
      toDate: date,
      dayCount: 1,
      rangeText: date,
    };
  }
  if (input.period === 'week') {
    const weekStartsOn = input.weekStartsOn ?? 1;
    const start = startOfLocalWeek(now, weekStartsOn);
    const end = endOfLocalDay(addLocalDays(start, 6));
    const fromDate = toDateInput(start);
    const toDate = toDateInput(end);
    return {
      period: 'week',
      periodLabel: '本周',
      start,
      end,
      fromDate,
      toDate,
      dayCount: 7,
      rangeText: `${fromDate} — ${toDate}`,
    };
  }

  const today = startOfLocalDay(now);
  const rawFrom = parseDateInput(input.fromDate);
  const rawTo = parseDateInput(input.toDate);
  let from: number;
  let to: number;
  if (rawFrom == null && rawTo == null) {
    from = addLocalDays(today, -6);
    to = today;
  } else if (rawFrom == null) {
    from = rawTo as number;
    to = rawTo as number;
  } else if (rawTo == null) {
    from = rawFrom;
    to = today >= rawFrom ? today : rawFrom;
  } else {
    from = rawFrom;
    to = rawTo;
  }
  if (from > to) {
    const swap = from;
    from = to;
    to = swap;
  }
  const start = startOfLocalDay(from);
  const end = endOfLocalDay(to);
  const fromDate = toDateInput(start);
  const toDate = toDateInput(end);
  return {
    period: 'custom',
    periodLabel: '自定义',
    start,
    end,
    fromDate,
    toDate,
    dayCount: countDaysInclusive(start, end),
    rangeText: fromDate === toDate ? fromDate : `${fromDate} — ${toDate}`,
  };
}

export interface ReportEntityRow {
  count: number;
  high: number;
  medium: number;
  low: number;
  open: number;
  confirmed: number;
  falsePositive: number;
}

export interface ReportRuleRow extends ReportEntityRow {
  key: RuleKey;
  label: string;
}

export interface ReportCameraRow extends ReportEntityRow {
  key: string;
  label: string;
}

export interface ReportDayRow extends ReportEntityRow {
  key: string;
  /** YYYY-MM-DD */
  date: string;
  /** MM-DD */
  label: string;
  weekday: string;
  start: number;
}

export interface ReportSummary {
  range: ReportRange;
  total: number;
  open: number;
  confirmed: number;
  falsePositive: number;
  high: number;
  medium: number;
  low: number;
  /** 全部规则（含 0），按事件数降序、同数按 RULE_KEYS 顺序 */
  byRule: ReportRuleRow[];
  /** 摄像头/工位，按事件数降序 */
  byCamera: ReportCameraRow[];
  /** 区间内每一天（含 0 事件日），按日期升序 */
  byDay: ReportDayRow[];
  maxDayCount: number;
}

function emptyEntityRow(): ReportEntityRow {
  return { count: 0, high: 0, medium: 0, low: 0, open: 0, confirmed: 0, falsePositive: 0 };
}

function addEventToRow(row: ReportEntityRow, event: EventRecord): void {
  row.count += 1;
  if (event.severity === 'high') row.high += 1;
  else if (event.severity === 'medium') row.medium += 1;
  else row.low += 1;
  if (event.reviewStatus === 'open') row.open += 1;
  else if (event.reviewStatus === 'confirmed') row.confirmed += 1;
  else row.falsePositive += 1;
}

function severityBucket(severity: Severity): 'high' | 'medium' | 'low' {
  return severity === 'high' || severity === 'medium' ? severity : 'low';
}

/**
 * 从事件库计算区间报表。所有汇总都只由传入的事件与区间推导，不依赖隐式全局状态，
 * 因此界面展示、CSV 导出与单元测试使用同一套口径。
 */
export function buildReport(events: EventRecord[], range: ReportRange): ReportSummary {
  const inRange = events
    .filter((event) => event.triggeredAt >= range.start && event.triggeredAt <= range.end)
    .sort((a, b) => b.triggeredAt - a.triggeredAt);

  const summary: ReportSummary = {
    range,
    total: inRange.length,
    open: 0,
    confirmed: 0,
    falsePositive: 0,
    high: 0,
    medium: 0,
    low: 0,
    byRule: RULE_KEYS.map((key) => ({
      key,
      label: RULE_META[key]?.label ?? key,
      ...emptyEntityRow(),
    })),
    byCamera: [],
    byDay: [],
    maxDayCount: 0,
  };

  /* 按日桶（含没有事件的日期） */
  const dayMap = new Map<string, ReportDayRow>();
  const cursor = new Date(startOfLocalDay(range.start));
  const last = startOfLocalDay(range.end);
  while (cursor.getTime() <= last) {
    const dayStart = cursor.getTime();
    const date = toDateInput(dayStart);
    const row: ReportDayRow = {
      key: date,
      date,
      label: date.slice(5),
      weekday: WEEKDAY_LABELS[cursor.getDay()],
      start: dayStart,
      ...emptyEntityRow(),
    };
    dayMap.set(date, row);
    summary.byDay.push(row);
    cursor.setDate(cursor.getDate() + 1);
    cursor.setHours(0, 0, 0, 0);
  }

  const ruleMap = new Map<RuleKey, ReportRuleRow>(summary.byRule.map((row) => [row.key, row]));
  const cameraMap = new Map<string, ReportCameraRow>();

  for (const event of inRange) {
    if (event.reviewStatus === 'open') summary.open += 1;
    else if (event.reviewStatus === 'confirmed') summary.confirmed += 1;
    else if (event.reviewStatus === 'false_positive') summary.falsePositive += 1;
    const level = severityBucket(event.severity);
    summary[level] += 1;

    const ruleRow = ruleMap.get(event.type);
    if (ruleRow) addEventToRow(ruleRow, event);

    const cameraId = event.cameraId || 'unknown';
    const cameraName = (event.cameraName ?? '').trim();
    const dateKey = toDateInput(event.triggeredAt);
    const dayRow = dayMap.get(dateKey);
    if (dayRow) addEventToRow(dayRow, event);

    let cameraRow = cameraMap.get(cameraId);
    if (!cameraRow) {
      cameraRow = {
        key: cameraId,
        label: cameraName || event.cameraId || '未知工位',
        ...emptyEntityRow(),
      };
      cameraMap.set(cameraId, cameraRow);
    } else if (
      cameraName &&
      (cameraRow.label === cameraId || cameraRow.label === event.cameraId || cameraRow.label === '未知工位')
    ) {
      cameraRow.label = cameraName;
    }
    addEventToRow(cameraRow, event);
  }

  const ruleOrder = new Map<RuleKey, number>(RULE_KEYS.map((key, index) => [key, index]));
  summary.byRule.sort(
    (a, b) => b.count - a.count || (ruleOrder.get(a.key) ?? 0) - (ruleOrder.get(b.key) ?? 0),
  );
  summary.byCamera = [...cameraMap.values()].sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-Hans-CN'),
  );
  summary.maxDayCount = summary.byDay.reduce((max, row) => Math.max(max, row.count), 0);
  return summary;
}

/** 报表 CSV（带 UTF-8 BOM，Excel 可直接打开）。 */
export function buildReportCsv(report: ReportSummary, generatedAt: number = Date.now()): string {
  const lines: string[][] = [];
  const push = (row: Array<string | number>) => {
    lines.push(row.map((cell) => String(cell)));
  };
  const blank = () => lines.push(['']);

  push(['安修卫士 事件报表']);
  push(['统计区间', `${report.range.fromDate} 至 ${report.range.toDate}`]);
  push(['周期', report.range.periodLabel]);
  push(['生成时间', formatDateTime(generatedAt)]);
  blank();

  push(['指标', '数值']);
  push(['事件总数', report.total]);
  push(['高优先级', report.high]);
  push(['中优先级', report.medium]);
  push(['低优先级', report.low]);
  push(['待处理', report.open]);
  push(['已确认', report.confirmed]);
  push(['误报', report.falsePositive]);
  blank();

  push(['按规则', '事件数', '高优先级', '待处理', '已确认', '误报']);
  for (const row of report.byRule) {
    push([row.label, row.count, row.high, row.open, row.confirmed, row.falsePositive]);
  }
  push([
    '合计',
    report.total,
    report.high,
    report.open,
    report.confirmed,
    report.falsePositive,
  ]);
  blank();

  push(['按工位', '事件数', '高优先级', '待处理', '已确认', '误报']);
  for (const row of report.byCamera) {
    push([row.label, row.count, row.high, row.open, row.confirmed, row.falsePositive]);
  }
  if (report.byCamera.length === 0) push(['—', 0, 0, 0, 0, 0]);
  push([
    '合计',
    report.total,
    report.high,
    report.open,
    report.confirmed,
    report.falsePositive,
  ]);
  blank();

  push(['按日', '事件数', '高优先级', '中优先级', '低优先级', '待处理', '已确认', '误报']);
  for (const row of report.byDay) {
    push([
      row.date,
      row.count,
      row.high,
      row.medium,
      row.low,
      row.open,
      row.confirmed,
      row.falsePositive,
    ]);
  }
  push([
    '合计',
    report.total,
    report.high,
    report.medium,
    report.low,
    report.open,
    report.confirmed,
    report.falsePositive,
  ]);

  const csv = lines.map((row) => row.map((cell) => csvEscape(cell)).join(',')).join('\r\n');
  return `\uFEFF${csv}\r\n`;
}

