/**
 * 安修卫士 — 生效时段求值（纯函数，本地时间）
 *
 * 契约见 src/shared/types.ts 的 TimeWindow：
 * - days：0=周日、1=周一 … 6=周六；表示窗口的“起始日”。
 * - start/end：HH:mm（end 可为 24:00）。start 含、end 不含（半开区间）。
 * - start < end：当天窗口；start >= end：跨午夜，从 days 当天的 start 持续到次日 end
 *   （start === end 视为从当天 start 起 24 小时；经 normalizeSchedule 的配置不会出现该形态）。
 * - 缺省/空数组=全天生效；数组内任一窗口命中即生效；非法窗口被忽略。
 *
 * 说明：跨午夜窗口的 days 指“起始日”，例如 days=[1] 22:00–06:00 表示
 * 周一 22:00–24:00 与周二 00:00–06:00。仅按本地时间判断，不处理夏令时跳变。
 */

import type { TimeWindow } from './types';

/** 解析 HH:mm（允许 end 为 24:00）为当天分钟数；非法返回 null。 */
export function parseClockToMinutes(clock: string): number | null {
  if (typeof clock !== 'string') return null;
  const value = clock.trim();
  if (value === '24:00') return 24 * 60;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function toDate(at: Date | number): Date {
  return at instanceof Date ? at : new Date(at);
}

/**
 * 单个时间窗在给定时刻是否生效。
 * 非法窗口（空 days、非法时间、start=24:00 等）返回 false。
 */
export function isTimeWindowActive(window: TimeWindow, at: Date | number = new Date()): boolean {
  if (!window || typeof window !== 'object' || !Array.isArray(window.days)) return false;
  const days = new Set(
    window.days.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6),
  );
  if (days.size === 0) return false;

  const startMin = parseClockToMinutes(window.start);
  const endMin = parseClockToMinutes(window.end);
  // 24:00 只能作为结束时间；开始时间须在 00:00–23:59。
  if (startMin === null || endMin === null || startMin >= 24 * 60) return false;

  const date = toDate(at);
  if (Number.isNaN(date.getTime())) return false;
  const today = date.getDay();
  const minutes = date.getHours() * 60 + date.getMinutes();

  if (startMin < endMin) {
    // 当天窗口：start <= now < end。
    return days.has(today) && minutes >= startMin && minutes < endMin;
  }

  // 跨午夜（含 start === end 的 24 小时窗口）：
  // 今天是起始日且已到 start；或昨天是起始日且仍早于 end。
  const yesterday = (today + 6) % 7;
  return (
    (days.has(today) && minutes >= startMin) || (days.has(yesterday) && minutes < endMin)
  );
}

/**
 * 求值一组时间窗：未配置（undefined/null/空数组）=全天生效；
 * 任一窗口命中即生效；非法窗口忽略。
 */
export function isScheduleActive(
  schedule: TimeWindow[] | null | undefined,
  at: Date | number = new Date(),
): boolean {
  if (!Array.isArray(schedule) || schedule.length === 0) return true;
  return schedule.some((window) => isTimeWindowActive(window, at));
}
