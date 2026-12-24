import { describe, expect, it } from 'vitest';
import { RULE_KEYS, RULE_META } from '../src/shared/defaults';
import type { EventRecord } from '../src/shared/types';
import {
  addLocalDays,
  buildReport,
  buildReportCsv,
  countByRule,
  countByStatus,
  defaultCustomRange,
  endOfLocalDay,
  eventMatchesQuery,
  filterEvents,
  getCameraOptions,
  getFilterSuggestions,
  isEventFilterActive,
  parseDateInput,
  resolveDateRange,
  resolveReportRange,
  sortEventsByTimeDesc,
  startOfLocalDay,
  toDateInput,
} from '../src/renderer/lib/reports';
import { formatDateTime } from '../src/renderer/lib/format';

/** 本地时间构造，测试不依赖运行环境的时区。 */
function local(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  millisecond = 0,
): number {
  return new Date(year, month - 1, day, hour, minute, second, millisecond).getTime();
}

function makeEvent(
  input: Pick<EventRecord, 'id' | 'type' | 'triggeredAt'> & Partial<EventRecord>,
): EventRecord {
  return {
    severity: 'medium',
    cameraId: 'cam-1',
    cameraName: '1 号工位',
    trackId: 1,
    startedAt: input.triggeredAt,
    title: '事件',
    message: '事件',
    reviewStatus: 'open',
    ...input,
  };
}

/* 2026-12-22 是周二；本周（周一起）为 12-21 ~ 12-27 */
const NOW = local(2026, 12, 22, 10, 30);

const e1 = makeEvent({
  id: 'e1',
  type: 'helmet',
  severity: 'high',
  cameraId: 'cam-1',
  cameraName: '1 号工位',
  trackId: 7,
  triggeredAt: local(2026, 12, 22, 9, 0),
  title: '未佩戴安全帽',
  message: '检测到未佩戴安全帽',
  detail: '头部区域未见安全帽',
  reviewStatus: 'open',
  reviewNote: '夜班复核',
  meta: { zoneName: '冲压区', confidence: 0.91 },
});

const e2 = makeEvent({
  id: 'e2',
  type: 'phone',
  severity: 'medium',
  cameraId: 'cam-2',
  cameraName: '2 号工位',
  trackId: 12,
  triggeredAt: local(2026, 12, 21, 23, 30),
  title: '违规使用手机',
  message: '作业区检测到手机',
  reviewStatus: 'confirmed',
  reviewNote: '已通知班组长',
});

const e3 = makeEvent({
  id: 'e3',
  type: 'fall',
  severity: 'low',
  cameraId: 'cam-1',
  cameraName: '1 号工位（旧名）',
  trackId: 7,
  triggeredAt: local(2026, 12, 20, 8, 0),
  title: '疑似跌倒',
  message: '检测到人员倒地',
  reviewStatus: 'false_positive',
});

const e4 = makeEvent({
  id: 'e4',
  type: 'helmet',
  severity: 'medium',
  cameraId: 'cam-3',
  cameraName: '3 号工位',
  trackId: 3,
  triggeredAt: local(2026, 12, 22, 15, 0),
  title: '未佩戴安全帽',
  message: '检测到未佩戴安全帽',
  reviewStatus: 'false_positive',
});

const e5 = makeEvent({
  id: 'e5',
  type: 'zone',
  severity: 'low',
  cameraId: 'cam-2',
  cameraName: '',
  trackId: 9,
  triggeredAt: local(2026, 12, 19, 10, 0),
  title: '闯入禁区',
  message: '检测到人员进入禁区',
  reviewStatus: 'open',
});

const EVENTS = [e1, e2, e3, e4, e5];

describe('本地日期 / 区间', () => {
  it('计算本地自然日边界并支持日历加天', () => {
    expect(toDateInput(local(2026, 12, 22, 15, 30))).toBe('2026-12-22');
    expect(startOfLocalDay(local(2026, 12, 22, 15, 30))).toBe(local(2026, 12, 22));
    expect(endOfLocalDay(local(2026, 12, 22, 15, 30))).toBe(local(2026, 12, 22, 23, 59, 59, 999));
    expect(addLocalDays(local(2026, 12, 22, 15, 30), 1)).toBe(local(2026, 12, 23));
    expect(addLocalDays(local(2026, 12, 31, 15, 30), 1)).toBe(local(2027, 1, 1));
    expect(toDateInput(addLocalDays(local(2026, 12, 22), -6))).toBe('2026-12-16');
  });

  it('严格解析 YYYY-MM-DD；非法日期返回 null', () => {
    expect(parseDateInput('2026-12-22')).toBe(local(2026, 12, 22));
    expect(parseDateInput('2026-12-22 ')).toBe(local(2026, 12, 22));
    expect(parseDateInput('2026-02-30')).toBeNull();
    expect(parseDateInput('2026-13-01')).toBeNull();
    expect(parseDateInput('2026/12/22')).toBeNull();
    expect(parseDateInput('')).toBeNull();
    expect(parseDateInput(null)).toBeNull();
  });

  it('resolveDateRange 兼容 from > to，并支持单边开放', () => {
    expect(resolveDateRange('2026-12-21', '2026-12-22')).toEqual({
      start: local(2026, 12, 21),
      end: local(2026, 12, 22, 23, 59, 59, 999),
    });
    const swapped = resolveDateRange('2026-12-22', '2026-12-21');
    expect(swapped).toEqual(resolveDateRange('2026-12-21', '2026-12-22'));
    expect(resolveDateRange('2026-12-21', undefined)).toEqual({
      start: local(2026, 12, 21),
      end: null,
    });
    expect(resolveDateRange('', '2026-12-21')).toEqual({
      start: null,
      end: local(2026, 12, 21, 23, 59, 59, 999),
    });
    expect(resolveDateRange('not-a-date', 'also-bad')).toEqual({ start: null, end: null });
  });

  it('默认自定义区间为含今天在内的最近 7 天', () => {
    expect(defaultCustomRange(NOW)).toEqual({ fromDate: '2026-12-16', toDate: '2026-12-22' });
  });
});

describe('resolveReportRange 日 / 周 / 自定义', () => {
  it('今日：本地自然日', () => {
    const range = resolveReportRange({ period: 'today', now: NOW });
    expect(range.periodLabel).toBe('今日');
    expect(range.fromDate).toBe('2026-12-22');
    expect(range.toDate).toBe('2026-12-22');
    expect(range.start).toBe(local(2026, 12, 22));
    expect(range.end).toBe(local(2026, 12, 22, 23, 59, 59, 999));
    expect(range.dayCount).toBe(1);
    expect(range.rangeText).toBe('2026-12-22');
  });

  it('本周：周一 00:00 至周日 23:59:59.999', () => {
    const range = resolveReportRange({ period: 'week', now: NOW });
    expect(range.periodLabel).toBe('本周');
    expect(range.fromDate).toBe('2026-12-21');
    expect(range.toDate).toBe('2026-12-27');
    expect(range.start).toBe(local(2026, 12, 21));
    expect(range.end).toBe(local(2026, 12, 27, 23, 59, 59, 999));
    expect(range.dayCount).toBe(7);
    expect(range.rangeText).toBe('2026-12-21 — 2026-12-27');
  });

  it('周日起始可配置', () => {
    const range = resolveReportRange({ period: 'week', now: NOW, weekStartsOn: 0 });
    expect(range.fromDate).toBe('2026-12-20');
    expect(range.toDate).toBe('2026-12-26');
  });

  it('周日当天仍归入本周（周一起）', () => {
    const range = resolveReportRange({ period: 'week', now: local(2026, 12, 27, 23, 30) });
    expect(range.fromDate).toBe('2026-12-21');
    expect(range.toDate).toBe('2026-12-27');
  });

  it('自定义：含首尾；倒置自动交换；天数正确', () => {
    const range = resolveReportRange({
      period: 'custom',
      now: NOW,
      fromDate: '2026-12-01',
      toDate: '2026-12-03',
    });
    expect(range.periodLabel).toBe('自定义');
    expect(range.fromDate).toBe('2026-12-01');
    expect(range.toDate).toBe('2026-12-03');
    expect(range.start).toBe(local(2026, 12, 1));
    expect(range.end).toBe(local(2026, 12, 3, 23, 59, 59, 999));
    expect(range.dayCount).toBe(3);
    const reversed = resolveReportRange({
      period: 'custom',
      now: NOW,
      fromDate: '2026-12-03',
      toDate: '2026-12-01',
    });
    expect(reversed).toEqual(range);
  });

  it('自定义缺失/非法回退为最近 7 天，不会产生无界区间', () => {
    const fallback = resolveReportRange({ period: 'custom', now: NOW });
    expect(fallback.fromDate).toBe('2026-12-16');
    expect(fallback.toDate).toBe('2026-12-22');
    expect(fallback.dayCount).toBe(7);
    const invalid = resolveReportRange({
      period: 'custom',
      now: NOW,
      fromDate: 'bad',
      toDate: '2026-13-40',
    });
    expect(invalid.fromDate).toBe('2026-12-16');
    expect(invalid.toDate).toBe('2026-12-22');
  });

  it('自定义只给一侧时仍得到有界区间', () => {
    const fromOnly = resolveReportRange({
      period: 'custom',
      now: NOW,
      fromDate: '2026-12-01',
    });
    expect(fromOnly.fromDate).toBe('2026-12-01');
    expect(fromOnly.toDate).toBe('2026-12-22');
    const toOnly = resolveReportRange({ period: 'custom', now: NOW, toDate: '2026-12-05' });
    expect(toOnly.fromDate).toBe('2026-12-05');
    expect(toOnly.toDate).toBe('2026-12-05');
    const futureFrom = resolveReportRange({
      period: 'custom',
      now: NOW,
      fromDate: '2027-01-05',
    });
    expect(futureFrom.fromDate).toBe('2027-01-05');
    expect(futureFrom.toDate).toBe('2027-01-05');
  });
});

describe('filterEvents 组合筛选', () => {
  it('空条件返回全部并保持顺序，不修改输入数组', () => {
    const input = [e2, e1, e3];
    const result = filterEvents(input, {});
    expect(result).toEqual(input);
    expect(input).toEqual([e2, e1, e3]);
    expect(filterEvents(input, { query: '   ', cameraId: 'all', type: 'all', status: 'all' })).toEqual(
      input,
    );
  });

  it('搜索标题、规则名、备注、摄像头、人员编号，多关键词为 AND', () => {
    expect(filterEvents(EVENTS, { query: '安全帽' }).map((event) => event.id)).toEqual(['e1', 'e4']);
    expect(filterEvents(EVENTS, { query: '作业区使用手机' }).map((event) => event.id)).toEqual([
      'e2',
    ]);
    expect(filterEvents(EVENTS, { query: '夜班' }).map((event) => event.id)).toEqual(['e1']);
    expect(filterEvents(EVENTS, { query: '#12' }).map((event) => event.id)).toEqual(['e2']);
    expect(filterEvents(EVENTS, { query: '2 号工位' }).map((event) => event.id)).toEqual(['e2']);
    expect(filterEvents(EVENTS, { query: '手机 2 号' }).map((event) => event.id)).toEqual(['e2']);
    expect(filterEvents(EVENTS, { query: '2 号' }).map((event) => event.id)).toEqual(['e2']);
    expect(filterEvents(EVENTS, { query: '不存在的词' })).toEqual([]);
  });

  it('搜索不区分大小写并覆盖 id', () => {
    expect(filterEvents(EVENTS, { query: 'E3' }).map((event) => event.id)).toEqual(['e3']);
    expect(filterEvents(EVENTS, { query: 'e1' }).map((event) => event.id)).toEqual(['e1']);
  });

  it('类型 / 状态 / 摄像头可组合', () => {
    expect(filterEvents(EVENTS, { type: 'helmet' }).map((event) => event.id)).toEqual(['e1', 'e4']);
    expect(filterEvents(EVENTS, { status: 'open' }).map((event) => event.id)).toEqual(['e1', 'e5']);
    expect(filterEvents(EVENTS, { status: 'confirmed' }).map((event) => event.id)).toEqual(['e2']);
    expect(filterEvents(EVENTS, { status: 'false_positive' }).map((event) => event.id)).toEqual([
      'e3',
      'e4',
    ]);
    expect(filterEvents(EVENTS, { cameraId: 'cam-1' }).map((event) => event.id)).toEqual([
      'e1',
      'e3',
    ]);
    expect(
      filterEvents(EVENTS, { type: 'helmet', status: 'open' }).map((event) => event.id),
    ).toEqual(['e1']);
    expect(
      filterEvents(EVENTS, { cameraId: 'cam-2', type: 'phone' }).map((event) => event.id),
    ).toEqual(['e2']);
    expect(filterEvents(EVENTS, { type: 'smoking' })).toEqual([]);
    expect(filterEvents(EVENTS, { cameraId: 'cam-404' })).toEqual([]);
  });

  it('日期区间按本地自然日含首含尾；倒置自动交换', () => {
    expect(
      filterEvents(EVENTS, { fromDate: '2026-12-21', toDate: '2026-12-22' }).map((event) => event.id),
    ).toEqual(['e1', 'e2', 'e4']);
    expect(
      filterEvents(EVENTS, { fromDate: '2026-12-22', toDate: '2026-12-21' }).map((event) => event.id),
    ).toEqual(['e1', 'e2', 'e4']);
    expect(filterEvents(EVENTS, { fromDate: '2026-12-21' }).map((event) => event.id)).toEqual([
      'e1',
      'e2',
      'e4',
    ]);
    expect(filterEvents(EVENTS, { toDate: '2026-12-19' }).map((event) => event.id)).toEqual(['e5']);
    expect(
      filterEvents(EVENTS, { fromDate: '2026-12-22', toDate: '2026-12-22' }).map(
        (event) => event.id,
      ),
    ).toEqual(['e1', 'e4']);
    expect(
      filterEvents(EVENTS, { fromDate: '2027-01-01', toDate: '2027-01-31' }),
    ).toEqual([]);
    const ignored = filterEvents(EVENTS, { fromDate: 'bad', toDate: '2026-12-19' });
    expect(ignored.map((event) => event.id)).toEqual(['e5']);
    expect(filterEvents(EVENTS, { fromDate: 'bad', toDate: 'bad' })).toHaveLength(EVENTS.length);
  });

  it('日期边界：00:00:00.000 与 23:59:59.999 均计入当天', () => {
    const start = makeEvent({ id: 'start', type: 'helmet', triggeredAt: local(2026, 12, 22, 0, 0) });
    const end = makeEvent({
      id: 'end',
      type: 'helmet',
      triggeredAt: local(2026, 12, 22, 23, 59, 59, 999),
    });
    const before = makeEvent({
      id: 'before',
      type: 'helmet',
      triggeredAt: local(2026, 12, 21, 23, 59, 59, 999),
    });
    const after = makeEvent({ id: 'after', type: 'helmet', triggeredAt: local(2026, 12, 23) });
    expect(
      filterEvents([before, start, end, after], {
        fromDate: '2026-12-22',
        toDate: '2026-12-22',
      }).map((event) => event.id),
    ).toEqual(['start', 'end']);
  });

  it('eventMatchesQuery 独立可用', () => {
    expect(eventMatchesQuery(e1, '安全帽 夜班')).toBe(true);
    expect(eventMatchesQuery(e1, '安全帽 手机')).toBe(false);
    expect(eventMatchesQuery(e1, '   ')).toBe(true);
  });

  it('isEventFilterActive 识别有效筛选', () => {
    expect(isEventFilterActive({})).toBe(false);
    expect(isEventFilterActive({ query: '   ', cameraId: 'all', type: 'all', status: 'all' })).toBe(
      false,
    );
    expect(isEventFilterActive({ query: '安全帽' })).toBe(true);
    expect(isEventFilterActive({ fromDate: '2026-12-22' })).toBe(true);
    expect(isEventFilterActive({ toDate: '2026-12-22' })).toBe(true);
    expect(isEventFilterActive({ cameraId: 'cam-1' })).toBe(true);
    expect(isEventFilterActive({ type: 'helmet' })).toBe(true);
    expect(isEventFilterActive({ status: 'open' })).toBe(true);
    expect(isEventFilterActive({ type: 'all', status: 'confirmed' })).toBe(true);
  });
});

describe('计数与筛选建议', () => {
  it('countByRule 覆盖全部规则（含 0）', () => {
    const counts = countByRule(EVENTS);
    expect(Object.keys(counts).sort()).toEqual([...RULE_KEYS].sort());
    expect(counts.helmet).toBe(2);
    expect(counts.phone).toBe(1);
    expect(counts.fall).toBe(1);
    expect(counts.zone).toBe(1);
    for (const key of RULE_KEYS) {
      if (!['helmet', 'phone', 'fall', 'zone'].includes(key)) expect(counts[key]).toBe(0);
    }
    expect(Object.values(counts).reduce((sum, count) => sum + count, 0)).toBe(EVENTS.length);
  });

  it('countByStatus 统计三种复核状态', () => {
    expect(countByStatus(EVENTS)).toEqual({ open: 2, confirmed: 1, false_positive: 2 });
  });

  it('sortEventsByTimeDesc 不修改原数组', () => {
    const input = [e2, e1, e4];
    const sorted = sortEventsByTimeDesc(input);
    expect(sorted.map((event) => event.id)).toEqual(['e4', 'e1', 'e2']);
    expect(input.map((event) => event.id)).toEqual(['e2', 'e1', 'e4']);
  });

  it('摄像头选项按事件数降序，名称取最近一条非空 cameraName', () => {
    const options = getCameraOptions(EVENTS);
    expect(options).toEqual([
      { id: 'cam-1', label: '1 号工位', count: 2 },
      { id: 'cam-2', label: '2 号工位', count: 2 },
      { id: 'cam-3', label: '3 号工位', count: 1 },
    ]);
    const older = makeEvent({
      id: 'older',
      type: 'helmet',
      cameraId: 'cam-9',
      cameraName: '旧工位名',
      triggeredAt: local(2026, 12, 18),
    });
    const newer = makeEvent({
      id: 'newer',
      type: 'helmet',
      cameraId: 'cam-9',
      cameraName: '',
      triggeredAt: local(2026, 12, 19),
    });
    expect(getCameraOptions([older, newer])).toEqual([
      { id: 'cam-9', label: '旧工位名', count: 2 },
    ]);
    const unnamed = makeEvent({
      id: 'unnamed',
      type: 'helmet',
      cameraId: 'cam-unknown',
      cameraName: '',
      triggeredAt: local(2026, 12, 19),
    });
    expect(getCameraOptions([unnamed])[0]).toEqual({
      id: 'cam-unknown',
      label: 'cam-unknown',
      count: 1,
    });
  });

  it('空结果建议：逐项移除筛选并给出剩余条数', () => {
    const filter = { query: '安全帽', type: 'helmet' as const, status: 'open' as const };
    expect(filterEvents(EVENTS, filter).map((event) => event.id)).toEqual(['e1']);
    const suggestions = getFilterSuggestions(EVENTS, filter);
    expect(suggestions).toEqual([
      { key: 'query', label: '搜索：安全帽', count: 1 },
      { key: 'type', label: `类型：${RULE_META.helmet.label}`, count: 1 },
      { key: 'status', label: '状态：待处理', count: 2 },
    ]);
  });

  it('建议覆盖摄像头和日期，日期建议可单独移除', () => {
    const filter = {
      cameraId: 'cam-2',
      fromDate: '2026-12-19',
      toDate: '2026-12-22',
    };
    expect(filterEvents(EVENTS, filter).map((event) => event.id)).toEqual(['e2', 'e5']);
    expect(getFilterSuggestions(EVENTS, filter)).toEqual([
      { key: 'camera', label: '摄像头：2 号工位', count: 5 },
      { key: 'date', label: '日期：2026-12-19 – 2026-12-22', count: 2 },
    ]);
    expect(getFilterSuggestions(EVENTS, { fromDate: '2026-12-21' })).toEqual([
      { key: 'date', label: '日期：自 2026-12-21', count: 5 },
    ]);
    expect(getFilterSuggestions(EVENTS, { toDate: '2026-12-21' })).toEqual([
      { key: 'date', label: '日期：至 2026-12-21', count: 5 },
    ]);
    expect(getFilterSuggestions(EVENTS, {})).toEqual([]);
    expect(getFilterSuggestions(EVENTS, { query: '   ' })).toEqual([]);
  });
});

describe('buildReport 聚合', () => {
  it('本周报表：只统计区间内事件，规则/工位/按日汇总与 KPI 一致', () => {
    const range = resolveReportRange({ period: 'week', now: NOW });
    const report = buildReport(EVENTS, range);

    expect(report.total).toBe(3);
    expect(report.high).toBe(1);
    expect(report.medium).toBe(2);
    expect(report.low).toBe(0);
    expect(report.open).toBe(1);
    expect(report.confirmed).toBe(1);
    expect(report.falsePositive).toBe(1);

    expect(report.byRule).toHaveLength(RULE_KEYS.length);
    expect(report.byRule[0].key).toBe('helmet');
    expect(report.byRule[0]).toMatchObject({
      label: RULE_META.helmet.label,
      count: 2,
      high: 1,
      medium: 1,
      low: 0,
      open: 1,
      confirmed: 0,
      falsePositive: 1,
    });
    expect(report.byRule[1].key).toBe('phone');
    expect(report.byRule[1]).toMatchObject({
      count: 1,
      medium: 1,
      confirmed: 1,
    });
    expect(report.byRule.reduce((sum, row) => sum + row.count, 0)).toBe(report.total);
    // 3 条事件涉及 helmet×2 与 phone×1，其余规则均为 0（含 v1.2 新增规则）。
    expect(report.byRule.filter((row) => row.count === 0)).toHaveLength(RULE_KEYS.length - 2);

    expect(report.byCamera.map((row) => row.key)).toEqual(['cam-1', 'cam-2', 'cam-3']);
    expect(report.byCamera.map((row) => row.label)).toEqual(['1 号工位', '2 号工位', '3 号工位']);
    expect(report.byCamera.reduce((sum, row) => sum + row.count, 0)).toBe(report.total);
    expect(report.byCamera[0]).toMatchObject({ count: 1, high: 1, open: 1 });
    expect(report.byCamera[2]).toMatchObject({ count: 1, medium: 1, falsePositive: 1 });

    expect(report.byDay).toHaveLength(7);
    expect(report.byDay.map((row) => row.date)).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
    ]);
    expect(report.byDay[0]).toMatchObject({
      date: '2026-12-21',
      label: '12-21',
      weekday: '周一',
      count: 1,
      medium: 1,
      confirmed: 1,
    });
    expect(report.byDay[1]).toMatchObject({
      date: '2026-12-22',
      weekday: '周二',
      count: 2,
      high: 1,
      medium: 1,
      open: 1,
      falsePositive: 1,
    });
    expect(report.byDay.slice(2).every((row) => row.count === 0)).toBe(true);
    expect(report.byDay.reduce((sum, row) => sum + row.count, 0)).toBe(report.total);
    expect(report.maxDayCount).toBe(2);
  });

  it('事件恰在区间首尾也计入；区间外前后一刻排除', () => {
    const range = resolveReportRange({ period: 'week', now: NOW });
    const startEvent = makeEvent({
      id: 'start',
      type: 'helmet',
      triggeredAt: range.start,
    });
    const endEvent = makeEvent({
      id: 'end',
      type: 'phone',
      triggeredAt: range.end,
    });
    const before = makeEvent({ id: 'before', type: 'fall', triggeredAt: range.start - 1 });
    const after = makeEvent({ id: 'after', type: 'fall', triggeredAt: range.end + 1 });
    const report = buildReport([before, startEvent, endEvent, after], range);
    expect(report.total).toBe(2);
    expect(report.byDay[0].count).toBe(1);
    expect(report.byDay[report.byDay.length - 1].count).toBe(1);
    expect(report.byRule.find((row) => row.key === 'helmet')?.count).toBe(1);
    expect(report.byRule.find((row) => row.key === 'phone')?.count).toBe(1);
    expect(report.byRule.find((row) => row.key === 'fall')?.count).toBe(0);
  });

  it('今日报表只含今天；自定义报表跨天统计', () => {
    const today = resolveReportRange({ period: 'today', now: NOW });
    const todayReport = buildReport(EVENTS, today);
    expect(todayReport.total).toBe(2);
    expect(todayReport.high).toBe(1);
    expect(todayReport.byDay).toHaveLength(1);
    expect(todayReport.byDay[0]).toMatchObject({ date: '2026-12-22', count: 2 });

    const custom = resolveReportRange({
      period: 'custom',
      now: NOW,
      fromDate: '2026-12-19',
      toDate: '2026-12-22',
    });
    const customReport = buildReport(EVENTS, custom);
    expect(customReport.total).toBe(EVENTS.length);
    expect(customReport.byDay.map((row) => row.date)).toEqual([
      '2026-12-19',
      '2026-12-20',
      '2026-12-21',
      '2026-12-22',
    ]);
    expect(customReport.byDay.map((row) => row.count)).toEqual([1, 1, 1, 2]);
    expect(customReport.maxDayCount).toBe(2);
    expect(customReport.byCamera.find((row) => row.key === 'cam-2')).toMatchObject({
      label: '2 号工位',
      count: 2,
    });
  });

  it('未知/空工位名回退为 cameraId；空事件库得到全 0 报表', () => {
    const range = resolveReportRange({ period: 'today', now: NOW });
    const onlyUnnamed = makeEvent({
      id: 'u1',
      type: 'helmet',
      cameraId: 'cam-x',
      cameraName: '',
      triggeredAt: NOW,
    });
    const report = buildReport([onlyUnnamed], range);
    expect(report.byCamera).toEqual([
      {
        key: 'cam-x',
        label: 'cam-x',
        count: 1,
        high: 0,
        medium: 1,
        low: 0,
        open: 1,
        confirmed: 0,
        falsePositive: 0,
      },
    ]);

    const empty = buildReport([], range);
    expect(empty.total).toBe(0);
    expect(empty.high).toBe(0);
    expect(empty.byCamera).toEqual([]);
    expect(empty.byDay[0].count).toBe(0);
    expect(empty.maxDayCount).toBe(0);
    expect(empty.byRule.every((row) => row.count === 0)).toBe(true);
  });

  it('不修改传入事件数组', () => {
    const input = [e2, e1];
    const range = resolveReportRange({ period: 'week', now: NOW });
    buildReport(input, range);
    expect(input.map((event) => event.id)).toEqual(['e2', 'e1']);
  });
});

describe('buildReportCsv', () => {
  it('导出包含 BOM、区间、KPI、规则/工位/按日明细与合计', () => {
    const range = resolveReportRange({ period: 'week', now: NOW });
    const report = buildReport(EVENTS, range);
    const generatedAt = local(2026, 12, 22, 12, 0);
    const csv = buildReportCsv(report, generatedAt);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.endsWith('\r\n')).toBe(true);

    const lines = csv.slice(1).split('\r\n');
    const has = (line: string) => lines.includes(line);
    expect(has('安修卫士 事件报表')).toBe(true);
    expect(has('统计区间,2026-12-21 至 2026-12-27')).toBe(true);
    expect(has('周期,本周')).toBe(true);
    expect(has(`生成时间,${formatDateTime(generatedAt)}`)).toBe(true);
    expect(has('事件总数,3')).toBe(true);
    expect(has('高优先级,1')).toBe(true);
    expect(has('中优先级,2')).toBe(true);
    expect(has('低优先级,0')).toBe(true);
    expect(has('待处理,1')).toBe(true);
    expect(has('已确认,1')).toBe(true);
    expect(has('误报,1')).toBe(true);

    expect(has('按规则,事件数,高优先级,待处理,已确认,误报')).toBe(true);
    expect(has(`${RULE_META.helmet.label},2,1,1,0,1`)).toBe(true);
    expect(has(`${RULE_META.phone.label},1,0,0,1,0`)).toBe(true);
    // 规则表包含全部规则（含 0），再到合计
    const ruleStart = lines.indexOf('按规则,事件数,高优先级,待处理,已确认,误报');
    const ruleTotal = lines.indexOf('合计,3,1,1,1,1', ruleStart);
    expect(ruleTotal - ruleStart - 1).toBe(RULE_KEYS.length);

    expect(has('按工位,事件数,高优先级,待处理,已确认,误报')).toBe(true);
    expect(has('1 号工位,1,1,1,0,0')).toBe(true);
    expect(has('2 号工位,1,0,0,1,0')).toBe(true);
    expect(has('3 号工位,1,0,0,0,1')).toBe(true);
    expect(has('按日,事件数,高优先级,中优先级,低优先级,待处理,已确认,误报')).toBe(true);
    expect(has('2026-12-21,1,0,1,0,0,1,0')).toBe(true);
    expect(has('2026-12-22,2,1,1,0,1,0,1')).toBe(true);
    expect(has('2026-12-23,0,0,0,0,0,0,0')).toBe(true);
    expect(has('合计,3,1,2,0,1,1,1')).toBe(true);
    expect(lines.filter((line) => line === '合计,3,1,1,1,1')).toHaveLength(2);
  });

  it('空报表也能导出结构完整的 CSV', () => {
    const range = resolveReportRange({ period: 'today', now: NOW });
    const csv = buildReportCsv(buildReport([], range), NOW);
    const lines = csv.slice(1).split('\r\n');
    expect(lines).toContain('事件总数,0');
    expect(lines).toContain('按工位,事件数,高优先级,待处理,已确认,误报');
    expect(lines).toContain('—,0,0,0,0,0');
    expect(lines).toContain('2026-12-22,0,0,0,0,0,0,0');
  });
});
