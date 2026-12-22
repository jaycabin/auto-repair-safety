import type {
  AppConfig,
  CameraProfile,
  DutySettings,
  GeneralSettings,
  ModelProfile,
  NotificationSettings,
  QuietHours,
  RetentionSettings,
  RuleKey,
  RuleSettingsMap,
  Severity,
  Sensitivity,
  SourceConfig,
  SpeechPolicy,
  TimeWindow,
  WebhookChannel,
  ZoneTemplate,
} from './types';

export const APP_NAME = '安修卫士';
export const APP_NAME_EN = 'AutoRepair Guard';
export const APP_VERSION = '1.0.0';
export const APP_ID = 'com.jaycabin.autorepairguard';

export const CORE_RULE_KEYS: RuleKey[] = ['helmet', 'vest', 'fall', 'phone', 'zone'];
export const BEHAVIOR_RULE_KEYS: RuleKey[] = ['running', 'sleeping', 'climbing', 'smoking'];
export const RULE_KEYS: RuleKey[] = [...CORE_RULE_KEYS, ...BEHAVIOR_RULE_KEYS];

export const RULE_META: Record<
  RuleKey,
  { label: string; shortLabel: string; icon: string; severity: Severity; speech: string; description: string }
> = {
  helmet: {
    label: '未佩戴安全帽',
    shortLabel: '安全帽',
    icon: 'hard-hat',
    severity: 'medium',
    speech: '请佩戴安全帽',
    description: '头部可见但未检测到安全帽，持续达到确认时长后提醒。',
  },
  vest: {
    label: '未穿反光背心',
    shortLabel: '反光背心',
    icon: 'vest',
    severity: 'medium',
    speech: '请穿反光背心',
    description: '躯干可见但未检测到反光背心，持续达到确认时长后提醒。',
  },
  fall: {
    label: '疑似跌倒',
    shortLabel: '跌倒',
    icon: 'fall',
    severity: 'high',
    speech: '检测到疑似人员跌倒，请立即查看',
    description: '姿态判断为倒地并持续达到确认时长；车下作业区默认不自动告警。',
  },
  phone: {
    label: '作业区使用手机',
    shortLabel: '手机',
    icon: 'phone',
    severity: 'low',
    speech: '作业区域请勿使用手机',
    description: '人员附近检测到手机并持续达到确认时长；按现场规则可关闭。',
  },
  zone: {
    label: '闯入禁区',
    shortLabel: '禁区',
    icon: 'zone',
    severity: 'high',
    speech: '检测到人员进入禁区，请立即离开',
    description: '人员脚点进入标记为禁区的多边形区域并持续达到确认时长。',
  },
  running: {
    label: '作业区奔跑',
    shortLabel: '奔跑',
    icon: 'running',
    severity: 'medium',
    speech: '作业区域请勿奔跑',
    description: '人员在画面中持续快速移动，达到确认时长后提醒。',
  },
  sleeping: {
    label: '疑似睡岗',
    shortLabel: '睡岗',
    icon: 'sleeping',
    severity: 'medium',
    speech: '检测到疑似睡岗，请现场核实',
    description: '人员长时间保持坐、蹲、弯腰姿势且几乎不移动，达到确认时长后提醒。',
  },
  climbing: {
    label: '疑似攀爬',
    shortLabel: '攀爬',
    icon: 'climbing',
    severity: 'high',
    speech: '检测到疑似攀爬行为，请立即核实',
    description: '双腕持续高于肩部/头部且身体有明显上探动作，达到确认时长后提醒。',
  },
  smoking: {
    label: '疑似吸烟',
    shortLabel: '吸烟',
    icon: 'smoking',
    severity: 'medium',
    speech: '作业区域请勿吸烟',
    description: '手部持续靠近口鼻且无手机使用时提醒；属于启发式判断，需现场核实。',
  },
};

export const POSTURE_LABELS: Record<string, string> = {
  standing: '站立',
  walking: '行走',
  sitting: '坐姿',
  crouching: '蹲姿',
  bending: '弯腰',
  lying: '躺地',
  unknown: '识别中',
};

export const SENSITIVITY_LABELS: Record<Sensitivity, string> = {
  low: '低（少打扰）',
  standard: '标准',
  high: '高（更灵敏）',
};

/** 灵敏度 → 模型置信度阈值 */
export const THRESHOLDS: Record<
  Sensitivity,
  { person: number; ppe: number; phone: number; pose: number }
> = {
  low: { person: 0.5, ppe: 0.5, phone: 0.5, pose: 0.5 },
  standard: { person: 0.35, ppe: 0.4, phone: 0.4, pose: 0.35 },
  high: { person: 0.28, ppe: 0.3, phone: 0.3, pose: 0.28 },
};

export const MODEL_PROFILE_LABELS: Record<ModelProfile, string> = {
  standard: '标准（全部模型）',
  lite: '轻量（人员 + PPE）',
  behavior: '行为（人员 + 姿态）',
};

export const MODEL_PROFILE_SHORT: Record<ModelProfile, string> = {
  standard: '标准',
  lite: '轻量',
  behavior: '行为',
};

/** 当前模型档位下可用的规则；其余规则由分析器抑制，界面会标记为不可用。 */
export function isRuleSupportedByProfile(profile: ModelProfile, key: RuleKey): boolean {
  if (profile === 'lite') return ['helmet', 'vest', 'phone', 'zone'].includes(key);
  if (profile === 'behavior') {
    return ['fall', 'phone', 'zone', 'running', 'sleeping', 'climbing', 'smoking'].includes(key);
  }
  return true;
}

export const DEFAULT_QUIET_HOURS: QuietHours = {
  enabled: false,
  start: '22:00',
  end: '07:00',
};

export const DEFAULT_GENERAL: GeneralSettings = {
  analysisFps: 3,
  sensitivity: 'standard',
  audioEnabled: true,
  speechEnabled: true,
  showSkeleton: false,
  audioVolume: 0.8,
  speechVoice: '',
  speechRate: 1.05,
  speechPolicy: 'all',
  repeatUnhandledMin: 0,
  quietHours: { ...DEFAULT_QUIET_HOURS },
  modelProfile: 'standard',
};

export const DEFAULT_RULES: RuleSettingsMap = {
  helmet: { enabled: true, confirmSec: 2, cooldownSec: 60 },
  vest: { enabled: true, confirmSec: 2, cooldownSec: 60 },
  fall: { enabled: true, confirmSec: 1.2, cooldownSec: 30 },
  phone: { enabled: true, confirmSec: 2, cooldownSec: 60 },
  zone: { enabled: true, confirmSec: 0.8, cooldownSec: 60 },
  running: { enabled: false, confirmSec: 1, cooldownSec: 30 },
  sleeping: { enabled: false, confirmSec: 10, cooldownSec: 300 },
  climbing: { enabled: false, confirmSec: 1.2, cooldownSec: 60 },
  smoking: { enabled: false, confirmSec: 2, cooldownSec: 120 },
};

export const DEFAULT_DUTY: DutySettings = {
  autoLaunch: false,
  minimizeToTray: false,
  alwaysOnTop: false,
  startFullscreen: false,
  muteShortcut: true,
  rotateCameras: false,
  rotateSec: 30,
};

export const DEFAULT_RETENTION: RetentionSettings = {
  enabled: false,
  days: 30,
  maxStorageMb: 4096,
};

export const DEFAULT_NOTIFICATION: NotificationSettings = {
  enabled: false,
  minSeverity: 'high',
  includeDetail: true,
  channels: [],
};

export function makeDefaultNotification(): NotificationSettings {
  return { ...DEFAULT_NOTIFICATION, channels: [] };
}

export const MIN_PERSON_HEIGHT = 0.1;

export const DEFAULT_CAMERA_ID = 'cam-workshop-1';

export function makeDefaultCamera(name = '1 号工位', id = DEFAULT_CAMERA_ID): CameraProfile {
  return {
    id,
    name,
    zones: [],
    rules: cloneRules(DEFAULT_RULES),
  };
}

export function cloneRules(rules: RuleSettingsMap = DEFAULT_RULES): RuleSettingsMap {
  const out = {} as RuleSettingsMap;
  for (const key of RULE_KEYS) {
    out[key] = { ...rules[key] };
  }
  return out;
}

export function createDefaultConfig(): AppConfig {
  return {
    version: 2,
    activeCameraId: DEFAULT_CAMERA_ID,
    cameras: [makeDefaultCamera()],
    general: {
      ...DEFAULT_GENERAL,
      quietHours: { ...DEFAULT_GENERAL.quietHours },
    },
    duty: { ...DEFAULT_DUTY },
    retention: { ...DEFAULT_RETENTION },
    notifications: makeDefaultNotification(),
    zoneTemplates: [],
    activeSource: null,
  };
}

export const DEFAULT_SOURCE: SourceConfig | null = null;

/** 清理/校验配置，防止旧版本或手工编辑导致崩溃 */
export function normalizeConfig(input: unknown): AppConfig {
  const base = createDefaultConfig();
  if (!input || typeof input !== 'object') return base;
  const raw = input as Partial<AppConfig>;
  const cameras: CameraProfile[] = Array.isArray(raw.cameras) && raw.cameras.length
    ? raw.cameras
        .filter((c): c is CameraProfile => !!c && typeof c === 'object')
        .map((c, index) => {
          const fallback = makeDefaultCamera(`工位 ${index + 1}`, `cam-${index + 1}`);
          return {
            id: typeof c.id === 'string' && c.id ? c.id : fallback.id,
            name: typeof c.name === 'string' && c.name ? c.name : fallback.name,
            zones: Array.isArray(c.zones)
              ? c.zones
                  .filter((z) => z && Array.isArray(z.points) && z.points.length >= 3)
                  .map((z) => ({
                    id: z.id || `zone-${Math.random().toString(36).slice(2, 8)}`,
                    name: z.name || '未命名区域',
                    kind: z.kind === 'undercar' ? 'undercar' : 'restricted',
                    enabled: z.enabled !== false,
                    points: z.points.map((p) => ({ x: Number(p.x), y: Number(p.y) })),
                    ...(normalizeSchedule(z.schedule) ? { schedule: normalizeSchedule(z.schedule) } : {}),
                  }))
              : [],
            rules: mergeRules(c.rules),
            ...(normalizeSource(c.source) ? { source: normalizeSource(c.source) } : {}),
          };
        })
    : base.cameras;
  if (!cameras.length) cameras.push(makeDefaultCamera());
  const activeCameraId = cameras.some((c) => c.id === raw.activeCameraId)
    ? raw.activeCameraId!
    : cameras[0].id;
  const g = (raw.general ?? {}) as Partial<GeneralSettings>;
  const general: GeneralSettings = {
    analysisFps: clampNumber(Number(g.analysisFps), 1, 8, DEFAULT_GENERAL.analysisFps),
    sensitivity: (['low', 'standard', 'high'] as Sensitivity[]).includes(g.sensitivity as Sensitivity)
      ? (g.sensitivity as Sensitivity)
      : DEFAULT_GENERAL.sensitivity,
    audioEnabled: g.audioEnabled !== false,
    speechEnabled: g.speechEnabled !== false,
    showSkeleton: g.showSkeleton === true,
    audioVolume: clampNumber(Number(g.audioVolume), 0, 1, DEFAULT_GENERAL.audioVolume),
    speechVoice: typeof g.speechVoice === 'string' ? g.speechVoice.slice(0, 300) : '',
    speechRate: clampNumber(Number(g.speechRate), 0.5, 2, DEFAULT_GENERAL.speechRate),
    speechPolicy: g.speechPolicy === 'high' ? 'high' : 'all',
    repeatUnhandledMin: Math.round(clampNumber(Number(g.repeatUnhandledMin), 0, 120, DEFAULT_GENERAL.repeatUnhandledMin)),
    quietHours: normalizeQuietHours(g.quietHours),
    modelProfile: (['standard', 'lite', 'behavior'] as ModelProfile[]).includes(g.modelProfile as ModelProfile)
      ? (g.modelProfile as ModelProfile)
      : DEFAULT_GENERAL.modelProfile,
  };
  const dutyRaw = (raw.duty ?? {}) as Partial<DutySettings>;
  const duty: DutySettings = {
    autoLaunch: dutyRaw.autoLaunch === true,
    minimizeToTray: dutyRaw.minimizeToTray === true,
    alwaysOnTop: dutyRaw.alwaysOnTop === true,
    startFullscreen: dutyRaw.startFullscreen === true,
    muteShortcut: dutyRaw.muteShortcut !== false,
    rotateCameras: dutyRaw.rotateCameras === true,
    rotateSec: Math.round(clampNumber(Number(dutyRaw.rotateSec), 10, 300, DEFAULT_DUTY.rotateSec)),
  };
  const retentionRaw = (raw.retention ?? {}) as Partial<RetentionSettings>;
  const retention: RetentionSettings = {
    enabled: retentionRaw.enabled === true,
    days: Math.round(clampNumber(Number(retentionRaw.days), 1, 3650, DEFAULT_RETENTION.days)),
    maxStorageMb: Math.round(
      clampNumber(Number(retentionRaw.maxStorageMb), 128, 102400, DEFAULT_RETENTION.maxStorageMb),
    ),
  };
  const notifications = normalizeNotifications(raw.notifications);
  const zoneTemplates: ZoneTemplate[] = [];
  if (Array.isArray(raw.zoneTemplates)) {
    for (const item of raw.zoneTemplates.slice(0, 30)) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Partial<ZoneTemplate>;
      if (typeof t.id !== 'string' || !t.id) continue;
      if (!Array.isArray(t.points) || t.points.length < 3) continue;
      const points = t.points
        .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
        .map((p) => ({ x: Math.min(1, Math.max(0, Number(p.x))), y: Math.min(1, Math.max(0, Number(p.y))) }));
      if (points.length < 3) continue;
      zoneTemplates.push({
        id: t.id.slice(0, 80),
        name: typeof t.name === 'string' && t.name ? t.name.slice(0, 60) : '区域模板',
        kind: t.kind === 'undercar' ? 'undercar' : 'restricted',
        points,
      });
    }
  }
  return {
    version: 2,
    activeCameraId,
    cameras,
    general,
    duty,
    retention,
    notifications,
    zoneTemplates,
    activeSource: normalizeSource(raw.activeSource),
  };
}

function normalizeSource(source: unknown): SourceConfig | null {
  if (!source || typeof source !== 'object') return null;
  const s = source as SourceConfig;
  if (!['webcam', 'file', 'rtsp'].includes(s.type)) return null;
  const out: SourceConfig = { type: s.type };
  if (typeof s.label === 'string' && s.label) out.label = s.label.slice(0, 120);
  if (typeof s.deviceId === 'string') out.deviceId = s.deviceId.slice(0, 200);
  if (typeof s.fileName === 'string') out.fileName = s.fileName.slice(0, 260);
  if (typeof s.url === 'string') out.url = s.url.slice(0, 500);
  return out;
}

function normalizeQuietHours(input: unknown): QuietHours {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<QuietHours>;
  return {
    enabled: raw.enabled === true,
    start: normalizeClock(raw.start, DEFAULT_QUIET_HOURS.start),
    end: normalizeClock(raw.end, DEFAULT_QUIET_HOURS.end),
  };
}

function normalizeClock(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback;
}

const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;

/** 校验/清理生效时段；空数组/非法输入返回 undefined（全天生效） */
export function normalizeSchedule(input: unknown): TimeWindow[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const out: TimeWindow[] = [];
  for (const item of input.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<TimeWindow>;
    const days = Array.isArray(raw.days)
      ? Array.from(new Set(raw.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))).sort()
      : [];
    if (!days.length) continue;
    if (typeof raw.start !== 'string' || typeof raw.end !== 'string') continue;
    if (!CLOCK_RE.test(raw.start) || !CLOCK_RE.test(raw.end)) continue;
    if (raw.start === raw.end) continue;
    out.push({ days, start: raw.start, end: raw.end });
  }
  return out.length ? out : undefined;
}

function normalizeNotifications(input: unknown): NotificationSettings {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<NotificationSettings>;
  const channels: WebhookChannel[] = [];
  if (Array.isArray(raw.channels)) {
    for (const item of raw.channels.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Partial<WebhookChannel>;
      if (!c.id || typeof c.id !== 'string') continue;
      if (!['generic', 'wecom', 'dingtalk', 'feishu'].includes(c.provider as string)) continue;
      if (typeof c.url !== 'string' || !/^https?:\/\//i.test(c.url)) continue;
      channels.push({
        id: c.id.slice(0, 80),
        name: typeof c.name === 'string' && c.name ? c.name.slice(0, 60) : '通知渠道',
        provider: c.provider as WebhookChannel['provider'],
        url: c.url.slice(0, 600),
        ...(typeof c.secret === 'string' && c.secret ? { secret: c.secret.slice(0, 200) } : {}),
        enabled: c.enabled !== false,
      });
    }
  }
  return {
    enabled: raw.enabled === true,
    minSeverity: (['high', 'medium', 'low'] as Severity[]).includes(raw.minSeverity as Severity)
      ? (raw.minSeverity as Severity)
      : DEFAULT_NOTIFICATION.minSeverity,
    includeDetail: raw.includeDetail !== false,
    channels,
  };
}

function mergeRules(rules: Partial<RuleSettingsMap> | undefined): RuleSettingsMap {
  const out = cloneRules(DEFAULT_RULES);
  if (!rules || typeof rules !== 'object') return out;
  for (const key of RULE_KEYS) {
    const r = rules[key];
    if (!r) continue;
    const schedule = normalizeSchedule(r.schedule);
    out[key] = {
      enabled: r.enabled !== false,
      confirmSec: clampNumber(Number(r.confirmSec), 0.2, 15, out[key].confirmSec),
      cooldownSec: clampNumber(Number(r.cooldownSec), 1, 600, out[key].cooldownSec),
      ...(schedule ? { schedule } : {}),
    };
  }
  return out;
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function severityOf(type: RuleKey): Severity {
  return RULE_META[type].severity;
}
