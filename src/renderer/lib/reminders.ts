import type { GeneralSettings, QuietHours, Severity } from '../../shared/types';

function clockMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 24 || minutes > 59 || (hours === 24 && minutes !== 0)) return null;
  return hours * 60 + minutes;
}

/** 免打扰时段（本地时间）；start === end 视为未生效；支持跨午夜。 */
export function inQuietHours(quiet: QuietHours | undefined, date = new Date()): boolean {
  if (!quiet?.enabled) return false;
  const start = clockMinutes(quiet.start);
  const end = clockMinutes(quiet.end);
  if (start == null || end == null || start === end) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  if (start < end) return now >= start && now < end;
  return now >= start || now < end;
}

/** 语音播报范围：全部告警 / 仅高优先级；提示音不受此限制。 */
export function shouldSpeak(
  general: Pick<GeneralSettings, 'speechEnabled' | 'speechPolicy'>,
  severity: Severity,
): boolean {
  if (!general.speechEnabled) return false;
  return general.speechPolicy === 'all' || severity === 'high';
}

export function speechOptions(general: GeneralSettings): {
  voiceURI: string;
  rate: number;
  volume: number;
} {
  return {
    voiceURI: general.speechVoice,
    rate: general.speechRate,
    volume: general.audioVolume,
  };
}
