/**
 * 生效时段（#8）测试：
 * - 纯函数：本地时间、days 0=周日、跨午夜、24:00、边界半开区间、非法窗口；
 * - 分析器：规则在时段外不触发、跨午夜规则生效、进入时段时确认计时重新开始；
 * - 区域：禁区在时段外不生效（restricted/inZones 不包含）。
 */
import { describe, expect, it } from 'vitest';
import { SafetyAnalyzer, type AnalyzerConfig } from '../src/main/analyzer';
import { RULE_KEYS, cloneRules } from '../src/shared/defaults';
import { isScheduleActive, isTimeWindowActive, parseClockToMinutes } from '../src/shared/schedule';
import type {
  NormalizedBox,
  RawDetection,
  RuleKey,
  RuleSettings,
  TimeWindow,
  VisionFrameResult,
  Zone,
} from '../src/shared/types';

/** 2026-01-05 是周一；构造本地时间（月份 1 起）。 */
function local(year: number, month: number, day: number, hour: number, minute: number, second = 0, ms = 0): number {
  return new Date(year, month - 1, day, hour, minute, second, ms).getTime();
}
const monday = (hour: number, minute: number, second = 0, ms = 0): number =>
  local(2026, 1, 5, hour, minute, second, ms);
const tuesday = (hour: number, minute: number, second = 0, ms = 0): number =>
  local(2026, 1, 6, hour, minute, second, ms);
const sunday = (hour: number, minute: number): number => local(2026, 1, 4, hour, minute);

describe('schedule 纯函数', () => {
  it('2026-01-05 为周一、2026-01-04 为周日（测试基准自检）', () => {
    expect(new Date(monday(10, 0)).getDay()).toBe(1);
    expect(new Date(sunday(10, 0)).getDay()).toBe(0);
  });

  it('缺省/null/空数组 = 全天生效', () => {
    expect(isScheduleActive(undefined, monday(3, 0))).toBe(true);
    expect(isScheduleActive(null, monday(3, 0))).toBe(true);
    expect(isScheduleActive([], monday(3, 0))).toBe(true);
  });

  it('本地时间半开区间：start 含、end 不含；days 精确匹配', () => {
    const schedule: TimeWindow[] = [{ days: [1], start: '09:00', end: '17:00' }];
    expect(isScheduleActive(schedule, monday(8, 59, 59))).toBe(false);
    expect(isScheduleActive(schedule, monday(9, 0, 0))).toBe(true);
    expect(isScheduleActive(schedule, monday(12, 30))).toBe(true);
    expect(isScheduleActive(schedule, monday(16, 59, 59))).toBe(true);
    expect(isScheduleActive(schedule, monday(17, 0, 0))).toBe(false);
    expect(isScheduleActive(schedule, monday(23, 0))).toBe(false);
    expect(isScheduleActive(schedule, tuesday(10, 0))).toBe(false);
  });

  it('days 0=周日', () => {
    const schedule: TimeWindow[] = [{ days: [0], start: '08:00', end: '18:00' }];
    expect(isScheduleActive(schedule, sunday(12, 0))).toBe(true);
    expect(isScheduleActive(schedule, monday(12, 0))).toBe(false);
  });

  it('跨午夜：days 是起始日，次日凌晨仍生效', () => {
    const schedule: TimeWindow[] = [{ days: [1], start: '22:00', end: '06:00' }];
    expect(isScheduleActive(schedule, monday(21, 59))).toBe(false);
    expect(isScheduleActive(schedule, monday(22, 0))).toBe(true);
    expect(isScheduleActive(schedule, monday(23, 59))).toBe(true);
    expect(isScheduleActive(schedule, tuesday(0, 0))).toBe(true);
    expect(isScheduleActive(schedule, tuesday(5, 59))).toBe(true);
    expect(isScheduleActive(schedule, tuesday(6, 0))).toBe(false);
    expect(isScheduleActive(schedule, tuesday(23, 0))).toBe(false);
    // 周一凌晨 02:00 属于“周日起始”的窗口，不属于周一起始的窗口。
    expect(isScheduleActive(schedule, monday(2, 0))).toBe(false);
    // 若 days 同时包含周日，则周一凌晨属于周日的跨午夜窗口。
    const sunOvernight: TimeWindow[] = [{ days: [0], start: '22:00', end: '06:00' }];
    expect(isScheduleActive(sunOvernight, monday(2, 0))).toBe(true);
  });

  it('end=24:00 与 start===end（24 小时窗口）', () => {
    const untilMidnight: TimeWindow[] = [{ days: [1], start: '22:00', end: '24:00' }];
    expect(isScheduleActive(untilMidnight, monday(22, 0))).toBe(true);
    expect(isScheduleActive(untilMidnight, monday(23, 59, 59))).toBe(true);
    expect(isScheduleActive(untilMidnight, tuesday(0, 0))).toBe(false);

    const fullDay: TimeWindow[] = [{ days: [1], start: '00:00', end: '24:00' }];
    expect(isScheduleActive(fullDay, monday(0, 0))).toBe(true);
    expect(isScheduleActive(fullDay, monday(23, 59))).toBe(true);
    expect(isScheduleActive(fullDay, tuesday(0, 0))).toBe(false);

    const equal: TimeWindow[] = [{ days: [1], start: '08:00', end: '08:00' }];
    expect(isScheduleActive(equal, monday(8, 0))).toBe(true);
    expect(isScheduleActive(equal, tuesday(7, 59))).toBe(true);
    expect(isScheduleActive(equal, tuesday(8, 0))).toBe(false);
    expect(isScheduleActive(equal, monday(7, 59))).toBe(false);
  });

  it('多窗口任一命中；非法窗口忽略；bad date 返回 false', () => {
    const schedule: TimeWindow[] = [
      { days: [1], start: '09:00', end: '12:00' },
      { days: [1], start: '13:00', end: '17:00' },
    ];
    expect(isScheduleActive(schedule, monday(10, 0))).toBe(true);
    expect(isScheduleActive(schedule, monday(12, 30))).toBe(false);
    expect(isScheduleActive(schedule, monday(14, 0))).toBe(true);
    expect(isScheduleActive(schedule, new Date(Number.NaN))).toBe(false);

    const invalid: TimeWindow[] = [
      { days: [], start: '09:00', end: '17:00' },
      { days: [1], start: '25:00', end: '17:00' },
      { days: [1], start: '24:00', end: '06:00' },
      { days: [9], start: '09:00', end: '17:00' },
      { days: [1], start: '9:00', end: '17:00' },
    ];
    expect(isScheduleActive(invalid, monday(10, 0))).toBe(false);
    expect(isScheduleActive([...invalid, schedule[0]], monday(10, 0))).toBe(true);
    expect(isTimeWindowActive({ days: [1], start: '09:00', end: '17:00' }, monday(9, 0))).toBe(true);
  });

  it('parseClockToMinutes 解析规则', () => {
    expect(parseClockToMinutes('00:00')).toBe(0);
    expect(parseClockToMinutes('09:05')).toBe(545);
    expect(parseClockToMinutes('23:59')).toBe(1439);
    expect(parseClockToMinutes('24:00')).toBe(1440);
    expect(parseClockToMinutes('24:01')).toBeNull();
    expect(parseClockToMinutes('9:00')).toBeNull();
    expect(parseClockToMinutes('12:60')).toBeNull();
    expect(parseClockToMinutes('bad')).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* 分析器集成                                                          */
/* ------------------------------------------------------------------ */

const PERSON_BOX: NormalizedBox = { x: 0.35, y: 0.15, w: 0.22, h: 0.7 };

function personFrame(): VisionFrameResult {
  const det: RawDetection = { model: 'coco', label: 'person', score: 0.9, box: PERSON_BOX };
  return {
    width: 1280,
    height: 720,
    detections: [det],
    poses: [],
    timings: { preprocessMs: 0, detectMs: 0, poseMs: 0, totalMs: 0 },
  };
}

function configFor(
  keys: RuleKey[],
  overrides: Partial<Record<RuleKey, Partial<RuleSettings>>> = {},
  zones: Zone[] = [],
): AnalyzerConfig {
  const rules = cloneRules();
  for (const key of RULE_KEYS) {
    rules[key] = { ...rules[key], enabled: false };
  }
  for (const key of keys) rules[key] = { ...rules[key], enabled: true };
  for (const key of RULE_KEYS) {
    const override = overrides[key];
    if (override) rules[key] = { ...rules[key], ...override };
  }
  return {
    cameraId: 'cam-schedule',
    cameraName: '时段测试工位',
    zones,
    rules,
    sensitivity: 'standard',
  };
}

describe('分析器规则时段', () => {
  it('时段外不产生事件；时段内按 confirmSec 正常触发', () => {
    const schedule: TimeWindow[] = [{ days: [1], start: '09:00', end: '17:00' }];
    const config = configFor(['helmet'], {
      helmet: { enabled: true, confirmSec: 2, cooldownSec: 60, schedule },
    });

    const inside = new SafetyAnalyzer();
    const insideOut = [0, 1000, 2000].map((offset) =>
      inside.analyze({ raw: personFrame(), now: monday(10, 0) + offset, config }),
    );
    expect(insideOut[0].events).toHaveLength(0);
    expect(insideOut[1].events).toHaveLength(0);
    expect(insideOut[2].events.map((event) => event.type)).toEqual(['helmet']);

    const outside = new SafetyAnalyzer();
    const outsideOut = [0, 1000, 2000, 5000].map((offset) =>
      outside.analyze({ raw: personFrame(), now: monday(18, 0) + offset, config }),
    );
    for (const out of outsideOut) expect(out.events).toHaveLength(0);
  });

  it('跨午夜规则：周一 23:59:59 与周二 00:00:01 连续两次坏帧即可在周二触发', () => {
    const schedule: TimeWindow[] = [{ days: [1], start: '23:58', end: '00:05' }];
    const config = configFor(['helmet'], {
      helmet: { enabled: true, confirmSec: 2, cooldownSec: 60, schedule },
    });
    const analyzer = new SafetyAnalyzer();
    const first = analyzer.analyze({ raw: personFrame(), now: monday(23, 59, 59, 0), config });
    expect(first.events).toHaveLength(0);
    const second = analyzer.analyze({ raw: personFrame(), now: tuesday(0, 0, 1, 0), config });
    expect(second.events).toHaveLength(1);
    expect(second.events[0].type).toBe('helmet');
    expect(second.events[0].triggeredAt).toBe(tuesday(0, 0, 1, 0));
    expect(second.events[0].startedAt).toBe(monday(23, 59, 59, 0));
    // 00:06 已超出窗口：不触发。
    const late = analyzer.analyze({ raw: personFrame(), now: tuesday(0, 6, 0, 0), config });
    expect(late.events).toHaveLength(0);
  });

  it('进入时段时确认计时重新开始（不把时段外已累积的时间带入）', () => {
    const schedule: TimeWindow[] = [{ days: [1], start: '10:00', end: '10:05' }];
    const config = configFor(['helmet'], {
      helmet: { enabled: true, confirmSec: 2, cooldownSec: 60, schedule },
    });
    const analyzer = new SafetyAnalyzer();
    const before = analyzer.analyze({ raw: personFrame(), now: monday(9, 59, 59, 0), config });
    expect(before.events).toHaveLength(0);
    // 10:00:00.5 进入时段才开始计时；若沿用 09:59:59 的计时，10:00:01.5 就会触发。
    const inside1 = analyzer.analyze({ raw: personFrame(), now: monday(10, 0, 0, 500), config });
    expect(inside1.events).toHaveLength(0);
    const inside2 = analyzer.analyze({ raw: personFrame(), now: monday(10, 0, 1, 500), config });
    expect(inside2.events).toHaveLength(0);
    const inside3 = analyzer.analyze({ raw: personFrame(), now: monday(10, 0, 3, 0), config });
    expect(inside3.events).toHaveLength(1);
    expect(inside3.events[0].startedAt).toBe(monday(10, 0, 0, 500));
  });

  it('时段结束后的规则帧不会触发（confirmSec=0.2，时段外帧不补发）', () => {
    const schedule: TimeWindow[] = [{ days: [1], start: '10:00', end: '10:01' }];
    const config = configFor(['helmet'], {
      helmet: { enabled: true, confirmSec: 0.2, cooldownSec: 60, schedule },
    });
    const analyzer = new SafetyAnalyzer();
    const first = analyzer.analyze({ raw: personFrame(), now: monday(10, 0, 59, 0), config });
    expect(first.events).toHaveLength(0);
    const atEnd = analyzer.analyze({ raw: personFrame(), now: monday(10, 1, 0, 0), config });
    expect(atEnd.events).toHaveLength(0);
    const after = analyzer.analyze({ raw: personFrame(), now: monday(10, 1, 1, 0), config });
    expect(after.events).toHaveLength(0);
  });
});

describe('分析器区域时段', () => {
  const zone: Zone = {
    id: 'z-restricted-sched',
    name: '检测线入口',
    kind: 'restricted',
    enabled: true,
    points: [
      { x: 0.2, y: 0.6 },
      { x: 0.8, y: 0.6 },
      { x: 0.8, y: 1.0 },
      { x: 0.2, y: 1.0 },
    ],
    schedule: [{ days: [1], start: '09:00', end: '17:00' }],
  };

  it('时段内禁区内脚点触发 zone；时段外 restricted=false、inZones 为空且不触发', () => {
    const config = configFor(['zone'], { zone: { enabled: true, confirmSec: 0.8, cooldownSec: 60 } }, [zone]);

    const inside = new SafetyAnalyzer();
    const in1 = inside.analyze({ raw: personFrame(), now: monday(10, 0, 0, 0), config });
    expect(in1.persons[0]?.restricted).toBe(true);
    expect(in1.persons[0]?.inZones).toEqual(['检测线入口']);
    expect(in1.events).toHaveLength(0);
    const in2 = inside.analyze({ raw: personFrame(), now: monday(10, 0, 0, 900), config });
    expect(in2.events.map((event) => event.type)).toEqual(['zone']);

    const outside = new SafetyAnalyzer();
    const out1 = outside.analyze({ raw: personFrame(), now: monday(18, 0, 0, 0), config });
    expect(out1.persons[0]?.restricted).toBe(false);
    expect(out1.persons[0]?.inZones).toEqual([]);
    let total = 0;
    for (const offset of [0, 1000, 2000, 5000]) {
      total += outside.analyze({ raw: personFrame(), now: monday(18, 0) + offset, config }).events.length;
    }
    expect(total).toBe(0);
  });
});
