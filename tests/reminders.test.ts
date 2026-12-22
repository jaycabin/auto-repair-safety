import { describe, expect, it } from 'vitest';
import { inQuietHours, shouldSpeak, speechOptions } from '../src/renderer/lib/reminders';
import type { GeneralSettings, QuietHours } from '../src/shared/types';
import { DEFAULT_GENERAL } from '../src/shared/defaults';

function at(hour: number, minute = 0): Date {
  const date = new Date(2026, 11, 22, hour, minute, 0, 0);
  return date;
}

describe('提醒与免打扰策略', () => {
  const quiet = (over: Partial<QuietHours> = {}): QuietHours => ({
    enabled: true,
    start: '22:00',
    end: '07:00',
    ...over,
  });

  it('未开启或起止相同不进入免打扰', () => {
    expect(inQuietHours({ ...quiet(), enabled: false }, at(23))).toBe(false);
    expect(inQuietHours(quiet({ start: '08:00', end: '08:00' }), at(8))).toBe(false);
  });

  it('跨午夜区间覆盖前后两段，边界按左闭右开', () => {
    expect(inQuietHours(quiet(), at(22, 0))).toBe(true);
    expect(inQuietHours(quiet(), at(23, 59))).toBe(true);
    expect(inQuietHours(quiet(), at(0, 0))).toBe(true);
    expect(inQuietHours(quiet(), at(6, 59))).toBe(true);
    expect(inQuietHours(quiet(), at(7, 0))).toBe(false);
    expect(inQuietHours(quiet(), at(21, 59))).toBe(false);
  });

  it('日间区间不跨午夜', () => {
    const day = quiet({ start: '12:00', end: '14:00' });
    expect(inQuietHours(day, at(12, 0))).toBe(true);
    expect(inQuietHours(day, at(13, 30))).toBe(true);
    expect(inQuietHours(day, at(14, 0))).toBe(false);
    expect(inQuietHours(day, at(11, 59))).toBe(false);
  });

  it('语音范围：仅高优先级时只播报 high；关闭语音时不播报', () => {
    const general: GeneralSettings = { ...DEFAULT_GENERAL, speechEnabled: true, speechPolicy: 'high' };
    expect(shouldSpeak(general, 'high')).toBe(true);
    expect(shouldSpeak(general, 'medium')).toBe(false);
    expect(shouldSpeak(general, 'low')).toBe(false);
    expect(shouldSpeak({ ...general, speechPolicy: 'all' }, 'low')).toBe(true);
    expect(shouldSpeak({ ...general, speechEnabled: false }, 'high')).toBe(false);
  });

  it('语音参数来自通用设置', () => {
    const general: GeneralSettings = {
      ...DEFAULT_GENERAL,
      speechVoice: 'voice-zh',
      speechRate: 1.25,
      audioVolume: 0.5,
    };
    expect(speechOptions(general)).toEqual({ voiceURI: 'voice-zh', rate: 1.25, volume: 0.5 });
  });
});
