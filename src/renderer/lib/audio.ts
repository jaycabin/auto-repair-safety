import type { Severity } from '../../shared/types';

/**
 * 告警声音：Web Audio 实时合成，无任何外部音频文件。
 * 所有调用都静默容错 —— 音频不可用（无设备、被策略拦截、无 AudioContext）时不影响检测与界面。
 */

type AudioContextCtor = typeof AudioContext;

let audioContext: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (audioContext) return audioContext;
  try {
    const w = window as Window & { webkitAudioContext?: AudioContextCtor };
    const Ctor = window.AudioContext ?? w.webkitAudioContext;
    if (!Ctor) return null;
    audioContext = new Ctor();
    return audioContext;
  } catch {
    return null;
  }
}

/** 在用户手势（开始监测等）中调用，解锁浏览器自动播放策略。失败静默。 */
export function primeAudio(): void {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
  } catch {
    /* 静默降级 */
  }
}

interface ToneStep {
  freq: number;
  start: number;
  duration: number;
  gain: number;
  type: OscillatorType;
}

const PATTERNS: Record<Severity, ToneStep[]> = {
  // 高优先级：三连急促双音
  high: [
    { freq: 932, start: 0, duration: 0.16, gain: 0.16, type: 'square' },
    { freq: 1244, start: 0.19, duration: 0.16, gain: 0.16, type: 'square' },
    { freq: 932, start: 0.38, duration: 0.16, gain: 0.16, type: 'square' },
    { freq: 1244, start: 0.57, duration: 0.22, gain: 0.16, type: 'square' },
  ],
  // 中优先级：两连提示音
  medium: [
    { freq: 740, start: 0, duration: 0.18, gain: 0.13, type: 'triangle' },
    { freq: 740, start: 0.26, duration: 0.2, gain: 0.13, type: 'triangle' },
  ],
  // 低优先级：单声轻提示
  low: [{ freq: 520, start: 0, duration: 0.22, gain: 0.1, type: 'sine' }],
};

/** 播放与严重级别匹配的合成提示音；关闭声音、音量为 0 或初始化失败时静默返回。 */
export function playAlertTone(severity: Severity, enabled = true, volume = 1): void {
  if (!enabled) return;
  const level = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 1));
  if (level <= 0) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const pattern = PATTERNS[severity] ?? PATTERNS.medium;
    const base = ctx.currentTime + 0.03;
    for (const step of pattern) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = step.type;
      osc.frequency.setValueAtTime(step.freq, base + step.start);
      gain.gain.setValueAtTime(0.0001, base + step.start);
      gain.gain.exponentialRampToValueAtTime(step.gain * level, base + step.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, base + step.start + step.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(base + step.start);
      osc.stop(base + step.start + step.duration + 0.03);
    }
  } catch {
    /* 静默降级 */
  }
}

export interface SpeechOptions {
  /** SpeechSynthesisVoice.voiceURI；空/无效时使用系统默认中文语音 */
  voiceURI?: string;
  /** 语速 0.5–2 */
  rate?: number;
  /** 音量 0–1 */
  volume?: number;
}

/**
 * 当前浏览器/系统可用的语音列表。
 * Linux/Electron 需要 speech-dispatcher 和可用的中文语音引擎（由主进程开启
 * enable-speech-dispatcher 开关）；普通 Windows 使用系统语音引擎。
 */
export function getSpeechVoices(): SpeechSynthesisVoice[] {
  try {
    if (typeof window === 'undefined' || !window.speechSynthesis) return [];
    return window.speechSynthesis.getVoices();
  } catch {
    return [];
  }
}

/**
 * 中文语音播报；失败、语音不可用或关闭时静默降级（提示音仍在）。
 * 返回值仅表示已向 speechSynthesis 提交播报，不代表系统音色一定存在；
 * 设置页在无 voice 时会先提示用户，而不是假装试听成功。
 */
export function speakAlert(text: string, enabled = true, options: SpeechOptions = {}): boolean {
  if (!enabled || !text) return false;
  try {
    if (typeof window === 'undefined' || typeof window.speechSynthesis === 'undefined') return false;
    if (typeof SpeechSynthesisUtterance === 'undefined') return false;
    const synth = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'zh-CN';
    utterance.rate = Math.min(2, Math.max(0.5, Number(options.rate) || 1.05));
    utterance.pitch = 1;
    utterance.volume = Math.min(1, Math.max(0, options.volume ?? 1));
    if (options.voiceURI) {
      const voice = synth.getVoices().find((item) => item.voiceURI === options.voiceURI);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang || 'zh-CN';
      }
    }
    try {
      synth.cancel();
    } catch {
      /* 忽略 */
    }
    synth.speak(utterance);
    return true;
  } catch {
    /* 静默降级 */
    return false;
  }
}

export function stopSpeech(): void {
  try {
    if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
  } catch {
    /* 忽略 */
  }
}
