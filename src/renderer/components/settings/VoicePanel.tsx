import { useEffect, useRef, useState } from 'react';
import type { GeneralSettings } from '../../../shared/types';
import type { ToastKind } from '../../appTypes';
import { getSpeechVoices } from '../../lib/audio';
import { Toggle } from '../ui';

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  format,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  onCommit: (value: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const committedRef = useRef(value);

  useEffect(() => {
    setDraft(value);
    committedRef.current = value;
  }, [value]);

  const commit = () => {
    if (draft === committedRef.current) return;
    committedRef.current = draft;
    void onCommit(draft).catch(() => {
      committedRef.current = value;
      setDraft(value);
    });
  };

  return (
    <label className="setting-field setting-slider">
      <span className="setting-field-label">{label}</span>
      <span className="setting-slider-track">
        <input
          type="range"
          className="range"
          min={min}
          max={max}
          step={step}
          value={draft}
          onChange={(event) => setDraft(Number(event.target.value))}
          onPointerUp={commit}
          onKeyUp={commit}
          aria-label={label}
          aria-valuetext={format(draft)}
        />
        <output className="setting-value">{format(draft)}</output>
      </span>
    </label>
  );
}

export function VoicePanel({
  general,
  updateGeneral,
  notify,
}: {
  general: GeneralSettings;
  updateGeneral: (patch: Partial<GeneralSettings>) => Promise<unknown>;
  notify: (kind: ToastKind, message: string) => void;
}) {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => getSpeechVoices());

  useEffect(() => {
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
    if (!synth) return undefined;
    const refresh = () => setVoices(getSpeechVoices());
    refresh();
    synth.addEventListener('voiceschanged', refresh);
    return () => synth.removeEventListener('voiceschanged', refresh);
  }, []);

  const save = async (patch: Partial<GeneralSettings>, message?: string) => {
    try {
      await updateGeneral(patch);
      if (message) notify('success', message);
    } catch (error) {
      notify('error', `保存设置失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const hasCurrentVoice = !general.speechVoice || voices.some((v) => v.voiceURI === general.speechVoice);
  const repeatOptions = [0, 3, 5, 10, 15, 30];

  return (
    <div className="setting-extra" aria-label="语音与提醒策略">
      <label className="setting-field">
        <span className="setting-field-label">语音音色</span>
        <select
          className="input setting-select"
          value={general.speechVoice}
          onChange={(event) => void save({ speechVoice: event.target.value })}
          aria-label="语音音色"
        >
          <option value="">系统默认</option>
          {!hasCurrentVoice ? <option value={general.speechVoice}>当前音色</option> : null}
          {voices.map((voice) => (
            <option key={voice.voiceURI} value={voice.voiceURI}>
              {voice.name}
              {voice.lang ? ` · ${voice.lang}` : ''}
            </option>
          ))}
        </select>
      </label>
      {voices.length === 0 ? (
        <p className="setting-note" role="status">
          未检测到可用语音。Ubuntu 需要安装并启用 speech-dispatcher 及中文语音引擎；未安装时仍会播放提示音。
        </p>
      ) : null}

      <SliderRow
        label="语速"
        value={general.speechRate}
        min={0.5}
        max={2}
        step={0.05}
        format={(value) => `${value.toFixed(2)}×`}
        onCommit={(value) => save({ speechRate: value })}
      />
      <SliderRow
        label="音量"
        value={general.audioVolume}
        min={0}
        max={1}
        step={0.05}
        format={(value) => `${Math.round(value * 100)}%`}
        onCommit={(value) => save({ audioVolume: value })}
      />

      <div className="setting-field-pair">
        <label className="setting-field">
          <span className="setting-field-label">语音范围</span>
          <select
            className="input setting-select"
            value={general.speechPolicy}
            onChange={(event) =>
              void save({ speechPolicy: event.target.value === 'high' ? 'high' : 'all' })
            }
            aria-label="语音范围"
          >
            <option value="all">全部告警</option>
            <option value="high">仅高优先级</option>
          </select>
        </label>
        <label className="setting-field">
          <span className="setting-field-label">未处理重提醒</span>
          <select
            className="input setting-select"
            value={general.repeatUnhandledMin}
            onChange={(event) => void save({ repeatUnhandledMin: Number(event.target.value) || 0 })}
            aria-label="未处理重提醒"
          >
            {repeatOptions.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes === 0 ? '关闭' : `${minutes} 分钟`}
              </option>
            ))}
            {!repeatOptions.includes(general.repeatUnhandledMin) ? (
              <option value={general.repeatUnhandledMin}>{general.repeatUnhandledMin} 分钟</option>
            ) : null}
          </select>
        </label>
      </div>

      <div className="setting-quiet">
        <div className="setting-inline">
          <span className="setting-field-label">免打扰</span>
          <Toggle
            checked={general.quietHours.enabled}
            onChange={(next) => void save({ quietHours: { ...general.quietHours, enabled: next } })}
            label={`免打扰：${general.quietHours.enabled ? '已开启' : '已关闭'}`}
            size="sm"
          />
        </div>
        {general.quietHours.enabled ? (
          <div className="setting-quiet-times">
            <label>
              <span>开始</span>
              <input
                type="time"
                className="input"
                value={general.quietHours.start}
                onChange={(event) =>
                  void save({ quietHours: { ...general.quietHours, start: event.target.value || '22:00' } })
                }
                aria-label="免打扰开始时间"
              />
            </label>
            <label>
              <span>结束</span>
              <input
                type="time"
                className="input"
                value={general.quietHours.end}
                onChange={(event) =>
                  void save({ quietHours: { ...general.quietHours, end: event.target.value || '07:00' } })
                }
                aria-label="免打扰结束时间"
              />
            </label>
          </div>
        ) : null}
      </div>
    </div>
  );
}
