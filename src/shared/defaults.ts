import type {
  AppConfig,
  CameraProfile,
  GeneralSettings,
  RuleKey,
  RuleSettingsMap,
  Severity,
  Sensitivity,
  SourceConfig,
} from './types';

export const APP_NAME = '安修卫士';
export const APP_NAME_EN = 'AutoRepair Guard';
export const APP_VERSION = '1.0.0';
export const APP_ID = 'com.jaycabin.autorepairguard';

export const RULE_KEYS: RuleKey[] = ['helmet', 'vest', 'fall', 'phone', 'zone'];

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

export const DEFAULT_GENERAL: GeneralSettings = {
  analysisFps: 3,
  sensitivity: 'standard',
  audioEnabled: true,
  speechEnabled: true,
  showSkeleton: false,
};

export const DEFAULT_RULES: RuleSettingsMap = {
  helmet: { enabled: true, confirmSec: 2, cooldownSec: 60 },
  vest: { enabled: true, confirmSec: 2, cooldownSec: 60 },
  fall: { enabled: true, confirmSec: 1.2, cooldownSec: 30 },
  phone: { enabled: true, confirmSec: 2, cooldownSec: 60 },
  zone: { enabled: true, confirmSec: 0.8, cooldownSec: 60 },
};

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
  return {
    helmet: { ...rules.helmet },
    vest: { ...rules.vest },
    fall: { ...rules.fall },
    phone: { ...rules.phone },
    zone: { ...rules.zone },
  };
}

export function createDefaultConfig(): AppConfig {
  return {
    version: 1,
    activeCameraId: DEFAULT_CAMERA_ID,
    cameras: [makeDefaultCamera()],
    general: { ...DEFAULT_GENERAL },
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
                  }))
              : [],
            rules: mergeRules(c.rules),
          };
        })
    : base.cameras;
  if (!cameras.length) cameras.push(makeDefaultCamera());
  const activeCameraId = cameras.some((c) => c.id === raw.activeCameraId)
    ? raw.activeCameraId!
    : cameras[0].id;
  const general: GeneralSettings = {
    analysisFps: clampNumber(Number(raw.general?.analysisFps), 1, 8, DEFAULT_GENERAL.analysisFps),
    sensitivity: (['low', 'standard', 'high'] as Sensitivity[]).includes(raw.general?.sensitivity as Sensitivity)
      ? (raw.general!.sensitivity as Sensitivity)
      : DEFAULT_GENERAL.sensitivity,
    audioEnabled: raw.general?.audioEnabled !== false,
    speechEnabled: raw.general?.speechEnabled !== false,
    showSkeleton: raw.general?.showSkeleton === true,
  };
  const source = raw.activeSource;
  return {
    version: 1,
    activeCameraId,
    cameras,
    general,
    activeSource:
      source && typeof source === 'object' && ['webcam', 'file', 'rtsp'].includes(source.type)
        ? source
        : null,
  };
}

function mergeRules(rules: Partial<RuleSettingsMap> | undefined): RuleSettingsMap {
  const out = cloneRules(DEFAULT_RULES);
  if (!rules || typeof rules !== 'object') return out;
  for (const key of RULE_KEYS) {
    const r = rules[key];
    if (!r) continue;
    out[key] = {
      enabled: r.enabled !== false,
      confirmSec: clampNumber(Number(r.confirmSec), 0.2, 15, out[key].confirmSec),
      cooldownSec: clampNumber(Number(r.cooldownSec), 1, 600, out[key].cooldownSec),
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
