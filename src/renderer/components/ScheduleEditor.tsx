import { useEffect, useState } from 'react';
import { Clock3, Plus, Trash2 } from 'lucide-react';
import type { TimeWindow } from '../../shared/types';
import { Modal } from './Modal';
import { friendlyError } from '../lib/format';

const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_LABEL: Record<number, string> = {
  0: '日',
  1: '一',
  2: '二',
  3: '三',
  4: '四',
  5: '五',
  6: '六',
};

const PRESETS: Array<{ id: string; label: string; windows: TimeWindow[] }> = [
  { id: 'all', label: '全天', windows: [] },
  {
    id: 'day',
    label: '白班',
    windows: [{ days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' }],
  },
  {
    id: 'night',
    label: '夜班',
    windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '18:00', end: '08:00' }],
  },
];

function cloneWindows(value: TimeWindow[] | undefined): TimeWindow[] {
  return (value ?? []).map((window) => ({ ...window, days: [...window.days] }));
}

function sameWindows(a: TimeWindow[], b: TimeWindow[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function ScheduleEditor({
  open,
  title,
  value,
  onClose,
  onSave,
}: {
  open: boolean;
  title: string;
  value?: TimeWindow[];
  onClose: () => void;
  onSave: (windows: TimeWindow[] | undefined) => Promise<void> | void;
}) {
  const [windows, setWindows] = useState<TimeWindow[]>(() => cloneWindows(value));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const valueKey = JSON.stringify(value ?? []);

  useEffect(() => {
    if (!open) return;
    setWindows(cloneWindows(value));
    setError('');
    setSaving(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, valueKey]);

  const applyPreset = (preset: (typeof PRESETS)[number]) => {
    setWindows(cloneWindows(preset.windows));
    setError('');
  };

  const addWindow = () => {
    setWindows((prev) => [...prev, { days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' }]);
    setError('');
  };

  const updateWindow = (index: number, patch: Partial<TimeWindow>) => {
    setWindows((prev) => prev.map((window, i) => (i === index ? { ...window, ...patch } : window)));
    setError('');
  };

  const toggleDay = (index: number, day: number) => {
    setWindows((prev) =>
      prev.map((window, i) => {
        if (i !== index) return window;
        const has = window.days.includes(day);
        return {
          ...window,
          days: has ? window.days.filter((item) => item !== day) : [...window.days, day].sort((a, b) => a - b),
        };
      }),
    );
    setError('');
  };

  const removeWindow = (index: number) => {
    setWindows((prev) => prev.filter((_, i) => i !== index));
    setError('');
  };

  const submit = async () => {
    if (saving) return;
    for (const window of windows) {
      if (!window.days.length) {
        setError('每个时段至少选择一天');
        return;
      }
      if (!window.start || !window.end || window.start === window.end) {
        setError('开始与结束时间不能相同');
        return;
      }
    }
    setSaving(true);
    try {
      await onSave(windows.length ? windows : undefined);
      setSaving(false);
    } catch (err) {
      setError(friendlyError(err, '保存时段失败'));
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={title}
      onClose={() => {
        if (!saving) onClose();
      }}
      busy={saving}
      width={560}
      testId="schedule-editor"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={saving}>
            保存
          </button>
        </>
      }
    >
      <div className="schedule-editor">
        <div className="schedule-presets" role="group" aria-label="班次">
          <span className="ds-form-label">班次</span>
          {PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`schedule-preset ${sameWindows(windows, preset.windows) ? 'is-active' : ''}`}
              aria-pressed={sameWindows(windows, preset.windows)}
              onClick={() => applyPreset(preset)}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {windows.length === 0 ? (
          <div className="schedule-empty">
            <Clock3 size={15} aria-hidden="true" />
            全天生效
          </div>
        ) : (
          <div className="schedule-list">
            {windows.map((window, index) => {
              const overnight = window.end <= window.start;
              return (
                <div key={index} className="schedule-window">
                  <div className="schedule-window-head">
                    <span className="schedule-window-title">时段 {index + 1}</span>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => removeWindow(index)}
                      aria-label={`删除时段 ${index + 1}`}
                      title="删除时段"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                  <div className="schedule-days" role="group" aria-label={`时段 ${index + 1} 生效日`}>
                    {DAY_ORDER.map((day) => {
                      const active = window.days.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          className={`day-chip ${active ? 'is-active' : ''}`}
                          aria-pressed={active}
                          aria-label={`周${DAY_LABEL[day]}`}
                          onClick={() => toggleDay(index, day)}
                        >
                          {DAY_LABEL[day]}
                        </button>
                      );
                    })}
                  </div>
                  <div className="schedule-times">
                    <label>
                      <span>开始</span>
                      <input
                        type="time"
                        className="input"
                        value={window.start}
                        onChange={(event) => updateWindow(index, { start: event.target.value || '08:00' })}
                        aria-label={`时段 ${index + 1} 开始时间`}
                      />
                    </label>
                    <label>
                      <span>结束</span>
                      <input
                        type="time"
                        className="input"
                        value={window.end}
                        onChange={(event) => updateWindow(index, { end: event.target.value || '18:00' })}
                        aria-label={`时段 ${index + 1} 结束时间`}
                      />
                    </label>
                    {overnight ? <span className="schedule-overnight">次日</span> : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <button type="button" className="btn btn-sm btn-outline schedule-add" onClick={addWindow}>
          <Plus size={14} aria-hidden="true" />
          添加时段
        </button>
        {error ? (
          <p className="ds-form-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

export function scheduleSummary(schedule: TimeWindow[] | undefined): string {
  if (!schedule || schedule.length === 0) return '全天';
  if (schedule.length === 1) {
    const window = schedule[0];
    return `${window.start}–${window.end}${window.end <= window.start ? ' 次日' : ''}`;
  }
  return `${schedule.length} 个时段`;
}

export function scheduleDescription(schedule: TimeWindow[] | undefined): string {
  if (!schedule || schedule.length === 0) return '全天生效';
  const dayText = (days: number[]) =>
    DAY_ORDER.filter((day) => days.includes(day))
      .map((day) => `周${DAY_LABEL[day]}`)
      .join('、');
  return schedule
    .map(
      (window) =>
        `${dayText(window.days)} ${window.start}–${window.end}${window.end <= window.start ? '（次日）' : ''}`,
    )
    .join('；');
}
