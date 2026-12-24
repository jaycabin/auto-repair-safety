import {
  APP_NAME,
  APP_VERSION,
  POSTURE_LABELS,
  RULE_META,
  normalizeConfig,
  createDefaultConfig,
} from '../../shared/defaults';
import type {
  AddSampleResult,
  AppConfig,
  AppInfo,
  AuditRecord,
  AutoRepairApi,
  BackupExportResult,
  BackupImportResult,
  ClearSamplesResult,
  DetectRequest,
  DetectResult,
  EventRecord,
  EventReviewBatchResult,
  EventReviewChange,
  ExportResult,
  JsonOpenResult,
  NotificationTestResult,
  PersonAnalysis,
  RetentionRunResult,
  ReviewStatus,
  RtspFrame,
  RtspStartResult,
  RtspStatus,
  RuleKey,
  SampleSummary,
  SceneBoxDetection,
  SecurityResult,
  SecurityState,
  StorageInfo,
  WebhookChannel,
  Zone,
  ZoneKind,
} from '../../shared/types';
import { DEMO_H, DEMO_W, getDemoActors, renderDemoFrameDataUrl } from '../lib/demoScene';

/**
 * 浏览器演示 / 前端测试用的内置 mock API。
 * 仅当 window.autoRepairAPI 不存在时才由 api.ts 启用；真实 Electron 模式永远不会加载使用它。
 * 配置写入 localStorage，事件与快照保存在当前页面内存中（刷新后清空）。
 */

export interface MockAutoRepairApi extends AutoRepairApi {
  readonly __mock: true;
  /** 演示控制：立即生成一条模拟事件（同时进入下一次 detect 返回值与事件库） */
  triggerDemoEvent(type: RuleKey): EventRecord | null;
}

const CONFIG_KEY = 'arg.demo.config.v1';
const EVENT_LIMIT = 120;

const DEMO_ZONES: Zone[] = [
  {
    id: 'zone-demo-undercar',
    name: '举升机下方作业区',
    kind: 'undercar',
    enabled: true,
    points: [
      { x: 0.34, y: 0.46 },
      { x: 0.61, y: 0.46 },
      { x: 0.62, y: 0.66 },
      { x: 0.33, y: 0.66 },
    ],
  },
  {
    id: 'zone-demo-restricted',
    name: '配电柜禁区',
    kind: 'restricted',
    enabled: true,
    points: [
      { x: 0.79, y: 0.43 },
      { x: 0.95, y: 0.43 },
      { x: 0.95, y: 0.68 },
      { x: 0.79, y: 0.68 },
    ],
  },
];

/**
 * 演示模式场景框：与 demoScene 的合成车间画面对齐（车辆/火焰/烟雾仅作演示，
 * 不代表真实检测；真实模式由主进程按 raw detections 过滤后下发）。
 */
const DEMO_VEHICLE_BOX = { x: 0.34, y: 0.25, w: 0.3, h: 0.32 };
const DEMO_FIRE_BOX = { x: 0.61, y: 0.5, w: 0.11, h: 0.15 };
const DEMO_SMOKE_BOX = { x: 0.68, y: 0.4, w: 0.15, h: 0.2 };
/** 演示画面中"车辆经过"的时间窗（40 秒循环中的秒数） */
const DEMO_VEHICLE_WINDOW_START = 27;
const DEMO_VEHICLE_WINDOW_END = 37;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function seedDemoConfig(): AppConfig {
  const cfg = createDefaultConfig();
  const camera = cfg.cameras[0];
  if (camera) {
    camera.zones = clone(DEMO_ZONES);
  }
  return cfg;
}

function loadDemoConfig(): AppConfig {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (raw) return normalizeConfig(JSON.parse(raw));
    }
  } catch {
    /* 存储不可用时退回内存配置 */
  }
  return seedDemoConfig();
}

function persistDemoConfig(config: AppConfig): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    }
  } catch {
    /* 忽略配额/隐私模式错误，演示配置仅保留在内存 */
  }
}

function activeCameraOf(config: AppConfig) {
  return config.cameras.find((c) => c.id === config.activeCameraId) ?? config.cameras[0];
}

export function createMockApi(): MockAutoRepairApi {
  let config = loadDemoConfig();
  let events: EventRecord[] = [];
  const pendingEvents: EventRecord[] = [];
  const conditions = new Map<string, number>();
  const lastFired = new Map<string, number>();
  let eventSeq = 0;
  let detectSeq = 0;

  /** 手动演示触发后短时间内继续下发对应场景框（配合 LiveOverlay/标注导出验证） */
  const demoSceneBoxUntil: Record<'vehicle' | 'fire' | 'smoke', number> = {
    vehicle: 0,
    fire: 0,
    smoke: 0,
  };
  let rtspRunning = false;
  let rtspTimer: number | null = null;
  const rtspFrameCallbacks = new Set<(frame: RtspFrame) => void>();
  const rtspStatusCallbacks = new Set<(status: RtspStatus) => void>();
  let eventsChangedCallback: (() => void) | null = null;

  /* 浏览器演示的安全/审计/样本状态（仅当前页面内存；刷新后重置） */
  let demoPin = '';
  let demoUnlocked = true;
  let demoActor = '演示值班员';
  let auditSeq = 0;
  const demoAudit: AuditRecord[] = [];
  const demoSamples = new Map<string, { eventId: string; note?: string; createdAt: number; bytes: number }>();

  function addAudit(action: string, detail?: string): void {
    demoAudit.unshift({
      id: `demo-audit-${Date.now().toString(36)}-${(++auditSeq).toString(36)}`,
      at: Date.now(),
      actor: demoActor,
      action,
      detail,
    });
    if (demoAudit.length > 300) demoAudit.length = 300;
  }

  function demoLocked(): boolean {
    return !!demoPin && !demoUnlocked;
  }

  function demoState(): SecurityState {
    return {
      pinSet: !!demoPin,
      unlocked: !demoPin || demoUnlocked,
      actor: demoActor,
    };
  }

  function notifyEventsChanged(): void {
    try {
      eventsChangedCallback?.();
    } catch {
      /* 忽略演示回调异常 */
    }
  }

  function demoDownload(name: string, mime: string, text: string): ExportResult {
    try {
      if (typeof document === 'undefined') return { saved: false, error: '当前环境不支持文件下载' };
      const blob = new Blob([text], { type: mime });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* 忽略 */
        }
      }, 2000);
      return { saved: true, path: `演示模式 · 浏览器下载/${name}` };
    } catch (error) {
      return { saved: false, error: error instanceof Error ? error.message : '触发浏览器下载失败' };
    }
  }

  function demoDownloadBinary(
    name: string,
    blob: Blob,
  ): ExportResult & { bytes: number } {
    try {
      if (typeof document === 'undefined') {
        return { saved: false, error: '当前环境不支持文件下载', bytes: 0 };
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          /* 忽略 */
        }
      }, 2000);
      return { saved: true, path: `演示模式 · 浏览器下载/${name}`, bytes: blob.size };
    } catch (error) {
      return {
        saved: false,
        error: error instanceof Error ? error.message : '触发浏览器下载失败',
        bytes: 0,
      };
    }
  }

  function pickJsonFile(): Promise<JsonOpenResult> {
    if (typeof document === 'undefined') {
      return Promise.resolve({ opened: false, error: '当前环境不支持选择文件' });
    }
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.style.display = 'none';
      let settled = false;
      const finish = (result: JsonOpenResult) => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(result);
      };
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        if (!file) {
          finish({ opened: false, canceled: true });
          return;
        }
        void file
          .text()
          .then((text) => finish({ opened: true, data: text, path: file.name }))
          .catch((error: unknown) =>
            finish({ opened: false, error: error instanceof Error ? error.message : '读取文件失败' }),
          );
      });
      input.addEventListener('cancel', () => finish({ opened: false, canceled: true }));
      document.body.appendChild(input);
      input.click();
    });
  }

  function emitStatus(status: RtspStatus): void {
    for (const cb of rtspStatusCallbacks) {
      try {
        cb(status);
      } catch {
        /* 回调异常不影响 mock */
      }
    }
  }

  function makeEvent(
    type: RuleKey,
    trackId: number | undefined,
    cameraId: string,
    cameraName: string,
    startedAt: number,
    triggeredAt: number,
    snapshot: string | undefined,
    detail: string,
    confidence: number,
    extra: {
      zoneName?: string;
      zoneKind?: ZoneKind;
      posture?: string;
      manual?: boolean;
      meta?: Record<string, unknown>;
    } = {},
  ): EventRecord {
    const meta = RULE_META[type];
    // 场景级事件（occupancy/fire/smoke）不携带 trackId，与真实 analyze 输出保持一致
    const isScene = meta.scope === 'scene';
    const event: EventRecord = {
      id: `demo-evt-${triggeredAt.toString(36)}-${(++eventSeq).toString(36)}`,
      type,
      severity: meta.severity,
      cameraId,
      cameraName,
      ...(!isScene && trackId !== undefined ? { trackId } : {}),
      startedAt,
      triggeredAt,
      title: meta.label,
      message: meta.speech,
      detail,
      meta: {
        confidence,
        ...(extra.zoneName
          ? { zoneName: extra.zoneName, zoneKind: extra.zoneKind ?? 'restricted' }
          : {}),
        ...(extra.posture ? { posture: extra.posture } : {}),
        ...(extra.manual ? { manual: true } : {}),
        ...(extra.meta ?? {}),
      },
      reviewStatus: 'open',
      snapshotDataUrl: snapshot,
    };
    return event;
  }

  /** 把模拟事件写入内存事件库与待领取队列 */
  function addEvent(event: EventRecord): void {
    events.unshift(event);
    if (events.length > EVENT_LIMIT) events.length = EVENT_LIMIT;
    pendingEvents.push(event);
  }

  function triggerDemoEvent(type: RuleKey): EventRecord | null {
    const cam = activeCameraOf(config);
    if (!cam) return null;
    const now = Date.now();
    const rule = cam.rules[type];
    const meta = RULE_META[type];
    const isScene = meta.scope === 'scene';
    const snapshot = renderDemoFrameDataUrl(cam.zones, now, 960, 540) ?? undefined;
    const trackByType: Record<RuleKey, number> = {
      helmet: 12,
      vest: 27,
      fall: 41,
      phone: 35,
      zone: 58,
      running: 63,
      sleeping: 71,
      climbing: 18,
      smoking: 44,
      goggles: 12,
      gloves: 27,
      mask: 35,
      occupancy: 0,
      vehicle: 27,
      fire: 0,
      smoke: 0,
    };
    const postureByType: Record<RuleKey, string> = {
      helmet: 'walking',
      vest: 'standing',
      fall: 'lying',
      phone: 'crouching',
      zone: 'standing',
      running: 'walking',
      sleeping: 'sitting',
      climbing: 'standing',
      smoking: 'standing',
      goggles: 'walking',
      gloves: 'standing',
      mask: 'crouching',
      occupancy: 'standing',
      vehicle: 'standing',
      fire: 'standing',
      smoke: 'standing',
    };
    const restricted = cam.zones.find((z) => z.enabled !== false && z.kind === 'restricted');
    const trackId = trackByType[type];
    const extra: {
      zoneName?: string;
      zoneKind?: ZoneKind;
      posture?: string;
      manual?: boolean;
      meta?: Record<string, unknown>;
    } = { posture: postureByType[type], manual: true };
    const extraMeta: Record<string, unknown> = {};
    let detail: string;

    if (type === 'occupancy') {
      const limit = Math.max(1, Math.round(rule?.params?.limit ?? 4));
      const count = Math.min(99, limit + 1);
      extraMeta.count = count;
      extraMeta.limit = limit;
      extraMeta.trackIds = [12, 27, 35, 58, 63].slice(0, count);
      detail = `演示告警 · 手动触发（不经过模型推理） · 当前画面活跃人员 ${count} 人，超过上限 ${limit} 人`;
    } else if (type === 'fire' || type === 'smoke') {
      const box = type === 'fire' ? DEMO_FIRE_BOX : DEMO_SMOKE_BOX;
      const score = type === 'fire' ? 0.72 : 0.64;
      extraMeta.box = { ...box };
      extraMeta.threshold = 0.55;
      extraMeta.confidence = score;
      detail = `演示告警 · 手动触发（不经过模型推理） · 启发式${meta.shortLabel}候选分数 ${score.toFixed(2)}（阈值 0.55）`;
      demoSceneBoxUntil[type] = now + 10_000;
    } else if (type === 'vehicle') {
      extraMeta.vehicleType = 'car';
      extraMeta.gap = 0.045;
      extraMeta.speed = 0.12;
      extraMeta.proximity = rule?.params?.proximity ?? 0.06;
      extraMeta.vehicleTrackId = 3;
      extraMeta.vehicleBox = { ...DEMO_VEHICLE_BOX };
      detail = `演示告警 · 手动触发（不经过模型推理） · 人员 #${trackId} · 行驶车辆（car）接近，近似框间距 0.045（阈值 ${(rule?.params?.proximity ?? 0.06).toFixed(2)}），车辆估速 0.12 归一化位移/秒`;
      demoSceneBoxUntil.vehicle = now + 10_000;
    } else if (type === 'goggles' || type === 'gloves' || type === 'mask') {
      extraMeta.confidence = 0.88;
      extraMeta.heuristicScore = 0.88;
      extraMeta.heuristicThreshold = 0.55;
      extraMeta.heuristicSource = 'negative';
      detail = `人员 #${trackId} · 姿态：${POSTURE_LABELS[postureByType[type]] ?? '识别中'} · ${meta.shortLabel}：演示模拟未佩戴（启发式证据，需现场核实）`;
    } else {
      if (type === 'zone') {
        extra.zoneName = restricted?.name ?? '演示禁区';
        extra.zoneKind = 'restricted';
      }
      detail = `演示告警 · 手动触发（不经过模型推理） · 人员 #${trackId} · 姿态：${POSTURE_LABELS[postureByType[type]] ?? '识别中'}${extra.zoneName ? ` · 区域：${extra.zoneName}` : ''}`;
    }

    extra.meta = extraMeta;
    const event = makeEvent(
      type,
      isScene ? undefined : trackId,
      cam.id,
      cam.name,
      now - Math.max(600, Math.round((rule?.confirmSec ?? 1) * 1000)),
      now,
      snapshot,
      detail,
      0.97,
      extra,
    );
    event.title = `[演示] ${meta.label}`;
    addEvent(event);
    return clone(event);
  }

  const api: MockAutoRepairApi = {
    __mock: true,
    triggerDemoEvent,

    async getAppInfo(): Promise<AppInfo> {
      return {
        appName: APP_NAME,
        version: APP_VERSION,
        isPackaged: false,
        platform: 'browser-demo',
        dataDir: '演示模式 · 浏览器本地存储（localStorage / 内存）',
        eventsDir: '演示模式 · 事件保存在当前页面内存',
        modelsDir: 'models/（演示模式不加载真实模型）',
        models: [
          {
            name: 'YOLO11n（COCO）',
            file: 'coco-yolo11n.onnx',
            description: '人员（person）与手机（cell phone）检测',
            source: 'Ultralytics YOLO11n COCO 预训练权重',
            license: 'AGPL-3.0',
          },
          {
            name: 'YOLO11n-pose',
            file: 'pose-yolo11n.onnx',
            description: '17 个 COCO 关键点 → 站/走/坐/蹲/弯腰/躺地姿态',
            source: 'Ultralytics YOLO11n-pose',
            license: 'AGPL-3.0',
          },
          {
            name: 'PPE 安全帽 / 反光背心',
            file: 'ppe-yolo11n.onnx',
            description: 'hat / nohat / vest / novest / person',
            source: 'wesjos/Yolo-hard-hat-safety-vest',
            license: '模型卡 Apache-2.0（基座为 YOLO11）',
          },
        ],
        disclaimer:
          '本系统只做“检测 + 提醒 + 留证”，不自动处罚、不替代现场安全管理。公开模型未在汽修场地训练验证，输出仅供现场人员复核参考，不能作为处罚或事故责任认定的依据。演示模式使用合成画面与模拟事件，不代表真实检测效果。',
        capabilities: {
          autostart: 'unsupported',
          trayActive: false,
          muteShortcut: true,
          sessionType: null,
        },
      };
    },

    async getConfig(): Promise<AppConfig> {
      return clone(config);
    },

    async saveConfig(next: AppConfig): Promise<AppConfig> {
      config = normalizeConfig(next);
      persistDemoConfig(config);
      addAudit('config_saved', '保存配置');
      return clone(config);
    },

    async detect(request: DetectRequest): Promise<DetectResult> {
      detectSeq += 1;
      const now = request.timestamp || Date.now();
      const cam = activeCameraOf(config);
      const zones = cam?.zones ?? [];
      const rules = cam?.rules;
      const actors = getDemoActors(now, zones);
      const persons: PersonAnalysis[] = actors.map((actor) => ({
        trackId: actor.trackId,
        box: actor.box,
        score: actor.score,
        keypoints: actor.keypoints,
        posture: actor.posture,
        helmet: actor.helmet,
        vest: actor.vest,
        goggles: actor.goggles,
        gloves: actor.gloves,
        mask: actor.mask,
        phone: actor.phone,
        restricted: actor.restricted,
        underCar: actor.underCar,
        inZones: actor.inZones,
      }));
      const emitted: EventRecord[] = [];
      const touched = new Set<string>();
      const inferSnapshot = request.jpegDataUrl;

      const consider = (
        actor: (typeof actors)[number],
        type: RuleKey,
        active: boolean,
        extra: {
          zoneName?: string;
          zoneKind?: ZoneKind;
          meta?: Record<string, unknown>;
        } = {},
      ) => {
        const rule = rules?.[type];
        const key = `${type}:${actor.trackId}`;
        if (!active || !rule?.enabled) {
          conditions.delete(key);
          return;
        }
        touched.add(key);
        if (!conditions.has(key)) conditions.set(key, now);
        const since = conditions.get(key) as number;
        const firedAt = lastFired.get(key);
        const confirmed = now - since >= rule.confirmSec * 1000;
        const cooled = firedAt == null || now - firedAt >= rule.cooldownSec * 1000;
        if (!confirmed || !cooled) return;
        lastFired.set(key, now);
        const zoneHit = zones.find(
          (z) => z.enabled !== false && z.kind === 'restricted' && actor.inZones.includes(z.name),
        );
        const zoneName = extra.zoneName ?? zoneHit?.name;
        const zoneKind: ZoneKind | undefined = extra.zoneKind ?? (zoneName ? 'restricted' : undefined);
        const detailParts = [
          `人员 #${actor.trackId}`,
          `姿态：${POSTURE_LABELS[actor.posture] ?? '识别中'}`,
          `置信度 ${(actor.score * 100).toFixed(0)}%`,
        ];
        if (zoneName) detailParts.push(`区域：${zoneName}`);
        if (actor.underCar) detailParts.push('位于车下作业区');
        detailParts.push('演示模拟数据');
        if (!cam) return;
        emitted.push(
          makeEvent(
            type,
            actor.trackId,
            cam.id,
            cam.name,
            since,
            now,
            inferSnapshot,
            detailParts.join(' · '),
            actor.score,
            {
              zoneName,
              zoneKind,
              posture: actor.posture,
              ...(extra.meta ? { meta: extra.meta } : {}),
            },
          ),
        );
      };

      /** 场景级规则（occupancy）：全局计时/冷却，事件不带 trackId */
      const considerScene = (
        type: RuleKey,
        bad: boolean,
        detail: string,
        meta: Record<string, unknown>,
      ) => {
        const rule = rules?.[type];
        const key = `${type}:scene`;
        if (!bad || !rule?.enabled) {
          conditions.delete(key);
          return;
        }
        touched.add(key);
        if (!conditions.has(key)) conditions.set(key, now);
        const since = conditions.get(key) as number;
        const firedAt = lastFired.get(key);
        const confirmed = now - since >= rule.confirmSec * 1000;
        const cooled = firedAt == null || now - firedAt >= rule.cooldownSec * 1000;
        if (!confirmed || !cooled) return;
        lastFired.set(key, now);
        if (!cam) return;
        emitted.push(
          makeEvent(type, undefined, cam.id, cam.name, since, now, inferSnapshot, detail, 0.96, {
            meta,
          }),
        );
      };

      const ppeMeta = (): Record<string, unknown> => ({
        confidence: 0.6,
        heuristicScore: 0.6,
        heuristicThreshold: 0.55,
        heuristicSource: 'negative',
      });
      const cycleSec = (((now % 40000) + 40000) % 40000) / 1000;
      const vehicleWindow =
        cycleSec >= DEMO_VEHICLE_WINDOW_START && cycleSec < DEMO_VEHICLE_WINDOW_END;
      const vehicleMeta = {
        vehicleType: 'car',
        gap: 0.045,
        speed: 0.12,
        proximity: rules?.vehicle?.params?.proximity ?? 0.06,
        vehicleTrackId: 3,
      };

      for (const actor of actors) {
        consider(actor, 'helmet', actor.helmet === 'missing');
        consider(actor, 'vest', actor.vest === 'missing');
        consider(actor, 'goggles', actor.goggles === 'missing', { meta: ppeMeta() });
        consider(actor, 'gloves', actor.gloves === 'missing', { meta: ppeMeta() });
        consider(actor, 'mask', actor.mask === 'missing', { meta: ppeMeta() });
        consider(actor, 'fall', actor.posture === 'lying' && !actor.underCar);
        consider(actor, 'phone', actor.phone);
        consider(actor, 'zone', actor.restricted, { zoneKind: 'restricted' });
        // 演示：车辆经过时间窗内对车辆附近的两名人员触发"车辆接近"
        consider(
          actor,
          'vehicle',
          vehicleWindow && (actor.trackId === 27 || actor.trackId === 35),
          { meta: vehicleMeta },
        );
      }

      const occupancyCount = actors.length;
      const occupancyLimit = Math.max(
        1,
        Math.round(rules?.occupancy?.params?.limit ?? 4),
      );
      const occupancyBad = occupancyCount > occupancyLimit;
      considerScene(
        'occupancy',
        occupancyBad,
        `当前画面活跃人员 ${occupancyCount} 人，超过上限 ${occupancyLimit} 人（演示模拟数据）`,
        {
          count: occupancyCount,
          limit: occupancyLimit,
          trackIds: actors.map((actor) => actor.trackId),
        },
      );

      for (const key of [...conditions.keys()]) {
        if (!touched.has(key)) conditions.delete(key);
      }
      for (const event of emitted) addEvent(event);

      // 场景框：按规则启用状态提供演示车辆/火焰/烟雾框；真实模式由主进程过滤下发
      const sceneBoxes: SceneBoxDetection[] = [];
      if (rules?.vehicle?.enabled && (vehicleWindow || now < demoSceneBoxUntil.vehicle)) {
        sceneBoxes.push({
          kind: 'vehicle',
          label: 'car',
          score: 0.86,
          box: { ...DEMO_VEHICLE_BOX },
        });
      }
      if (rules?.fire?.enabled && now < demoSceneBoxUntil.fire) {
        sceneBoxes.push({
          kind: 'fire',
          label: 'fire',
          score: 0.72,
          box: { ...DEMO_FIRE_BOX },
        });
      }
      if (rules?.smoke?.enabled && now < demoSceneBoxUntil.smoke) {
        sceneBoxes.push({
          kind: 'smoke',
          label: 'smoke',
          score: 0.64,
          box: { ...DEMO_SMOKE_BOX },
        });
      }

      const pending = pendingEvents.splice(0, pendingEvents.length);
      const returnedEvents = [...pending, ...emitted];
      const inferenceMs = 22 + (detectSeq % 9);
      const totalMs = inferenceMs + 6;

      return {
        ok: true,
        frameId: request.frameId,
        timestamp: now,
        width: DEMO_W,
        height: DEMO_H,
        persons,
        events: returnedEvents,
        sceneBoxes,
        timings: { inferenceMs, totalMs },
      };
    },

    async listEvents(): Promise<EventRecord[]> {
      return clone(events).sort((a, b) => b.triggeredAt - a.triggeredAt);
    },

    async updateEventReview(id: string, status: ReviewStatus, note?: string): Promise<EventRecord | null> {
      const target = events.find((event) => event.id === id);
      if (!target) return null;
      target.reviewStatus = status;
      if (note !== undefined) target.reviewNote = note;
      target.reviewedAt = Date.now();
      target.reviewedBy = demoActor;
      const pending = pendingEvents.find((event) => event.id === id);
      if (pending) {
        pending.reviewStatus = status;
        if (note !== undefined) pending.reviewNote = note;
        pending.reviewedAt = target.reviewedAt;
        pending.reviewedBy = target.reviewedBy;
      }
      addAudit('event_reviewed', `${target.title} → ${status}`);
      return clone(target);
    },

    async updateEventReviews(changes: EventReviewChange[]): Promise<EventReviewBatchResult> {
      const updated: EventRecord[] = [];
      const missing: string[] = [];
      for (const change of Array.isArray(changes) ? changes : []) {
        if (!change || typeof change.id !== 'string') continue;
        const target = events.find((event) => event.id === change.id);
        if (!target) {
          missing.push(change.id);
          continue;
        }
        target.reviewStatus = change.status;
        if (change.note !== undefined) target.reviewNote = change.note;
        target.reviewedAt = Date.now();
        target.reviewedBy = demoActor;
        const pending = pendingEvents.find((event) => event.id === change.id);
        if (pending) {
          pending.reviewStatus = change.status;
          if (change.note !== undefined) pending.reviewNote = change.note;
          pending.reviewedAt = target.reviewedAt;
          pending.reviewedBy = target.reviewedBy;
        }
        updated.push(clone(target));
      }
      if (updated.length) addAudit('events_reviewed_batch', `${updated.length} 条 → ${changes[0]?.status ?? ''}`);
      return { updated, missing };
    },

    async getEventClip(_id: string): Promise<string | null> {
      // 演示模式不生成真实短视频
      return null;
    },

    async clearEvents(): Promise<void> {
      events = [];
      pendingEvents.length = 0;
      conditions.clear();
      lastFired.clear();
      addAudit('events_cleared', '清空事件');
    },

    async saveCsv(csv: string, defaultName: string): Promise<ExportResult> {
      return demoDownload(defaultName, 'text/csv;charset=utf-8', csv);
    },

    async saveJson(json: string, defaultName: string): Promise<ExportResult> {
      return demoDownload(defaultName, 'application/json;charset=utf-8', json);
    },

    /**
     * 演示模式：没有主进程 FFmpeg，无法把 WebM 转成 MP4；
     * 直接把 MediaRecorder 产出的 WebM 交给浏览器下载，并在路径中明确标注。
     */
    async exportAnnotatedVideo(
      buffer: ArrayBuffer | Uint8Array,
      defaultName: string,
    ): Promise<ExportResult> {
      try {
        const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        if (!bytes || bytes.byteLength === 0) {
          return { saved: false, error: '录制数据为空' };
        }
        if (bytes.byteLength > 512 * 1024 * 1024) {
          return { saved: false, error: '录制数据超过 512MiB 上限' };
        }
        const stem = (typeof defaultName === 'string' && defaultName.trim()
          ? defaultName.trim()
          : 'annotated-video'
        )
          .replace(/[\\/:*?"<>|]/g, '_')
          .replace(/\.(mp4|webm)$/i, '')
          .slice(0, 80);
        const name = `${stem || 'annotated-video'}.webm`;
        const blob = new Blob([bytes as unknown as BlobPart], { type: 'video/webm' });
        addAudit('annotated_video_exported', `标注视频：${name}`);
        return demoDownloadBinary(name, blob);
      } catch (error) {
        return {
          saved: false,
          error: error instanceof Error ? error.message : '演示模式导出标注视频失败',
        };
      }
    },

    async openJson(): Promise<JsonOpenResult> {
      return pickJsonFile();
    },

    async getStorageInfo(): Promise<StorageInfo> {
      const snapBytes = events.reduce((sum, event) => sum + (event.snapshotDataUrl?.length ?? 0), 0);
      return {
        dataDir: '浏览器演示（localStorage / 内存）',
        events: events.length,
        snapshots: events.filter((event) => event.snapshotDataUrl).length,
        clips: 0,
        samples: demoSamples.size,
        snapshotsBytes: snapBytes,
        clipsBytes: 0,
        samplesBytes: [...demoSamples.values()].reduce((sum, item) => sum + item.bytes, 0),
        auditBytes: JSON.stringify(demoAudit).length,
        totalBytes: snapBytes + JSON.stringify(demoAudit).length,
        retention: config.retention,
      };
    },

    async runRetention(): Promise<RetentionRunResult> {
      addAudit('retention_run', '演示模式：无本地文件可清理');
      return {
        removedEvents: 0,
        removedSnapshots: 0,
        removedClips: 0,
        freedBytes: 0,
        remainingEvents: events.length,
        ranAt: Date.now(),
      };
    },

    async exportBackup(): Promise<BackupExportResult> {
      const bundle = {
        format: 'autorepairguard-backup',
        version: 2,
        exportedAt: Date.now(),
        config,
        events,
      };
      const result = demoDownload('autorepairguard-backup.json', 'application/json;charset=utf-8', JSON.stringify(bundle));
      return { ...result, events: events.length, bytes: JSON.stringify(bundle).length };
    },

    async importBackup(): Promise<BackupImportResult> {
      const picked = await pickJsonFile();
      if (picked.canceled) return { imported: false, canceled: true };
      if (!picked.opened || !picked.data) {
        return { imported: false, error: picked.error ?? '未选择备份文件' };
      }
      try {
        const bundle = JSON.parse(picked.data) as { format?: string; config?: AppConfig; events?: EventRecord[] };
        if (bundle.format !== 'autorepairguard-backup' || !bundle.config || !Array.isArray(bundle.events)) {
          return { imported: false, error: '备份文件格式不正确' };
        }
        config = normalizeConfig(bundle.config);
        persistDemoConfig(config);
        events = bundle.events.filter((event) => event && typeof event.id === 'string');
        addAudit('backup_imported', `${events.length} 条事件`);
        notifyEventsChanged();
        return { imported: true, config: clone(config), eventsCount: events.length };
      } catch (error) {
        return { imported: false, error: error instanceof Error ? error.message : '导入失败' };
      }
    },

    async getSampleSummary(): Promise<SampleSummary> {
      const values = [...demoSamples.values()];
      return {
        count: values.length,
        bytes: values.reduce((sum, item) => sum + item.bytes, 0),
        lastAt: values.reduce((max, item) => Math.max(max, item.createdAt), 0) || undefined,
      };
    },

    async addMisreportSample(eventId: string, note?: string): Promise<AddSampleResult> {
      const target = events.find((event) => event.id === eventId);
      if (!target) return { saved: false, error: '事件不存在', count: demoSamples.size };
      if (!demoSamples.has(eventId)) {
        demoSamples.set(eventId, {
          eventId,
          note,
          createdAt: Date.now(),
          bytes: target.snapshotDataUrl?.length ?? 0,
        });
        target.sampleSavedAt = Date.now();
        addAudit('sample_added', target.title);
      }
      return { saved: true, id: eventId, count: demoSamples.size };
    },

    async exportMisreportSamples(): Promise<ExportResult> {
      const samples = [...demoSamples.values()].map((item) => ({
        ...item,
        event: events.find((event) => event.id === item.eventId),
      }));
      const result = demoDownload(
        'autorepairguard-samples.json',
        'application/json;charset=utf-8',
        JSON.stringify({ format: 'autorepairguard-samples', version: 2, exportedAt: Date.now(), samples }),
      );
      addAudit('samples_exported', `${samples.length} 条`);
      return result;
    },

    async clearMisreportSamples(): Promise<ClearSamplesResult> {
      const removed = demoSamples.size;
      demoSamples.clear();
      addAudit('samples_cleared', `${removed} 条`);
      return { cleared: true, removed };
    },

    async getSecurityState(): Promise<SecurityState> {
      return demoState();
    },

    async setSecurityPin(pin: string, currentPin?: string, actor?: string): Promise<SecurityResult> {
      if (!/^\d{4,8}$/.test(String(pin ?? ''))) {
        return { ok: false, error: 'PIN 需为 4–8 位数字', state: demoState() };
      }
      if (demoPin) {
        if (demoLocked() && currentPin !== demoPin) {
          return { ok: false, error: '当前 PIN 不正确', state: demoState() };
        }
        if (currentPin !== undefined && currentPin !== demoPin) {
          return { ok: false, error: '当前 PIN 不正确', state: demoState() };
        }
      }
      demoPin = String(pin);
      demoUnlocked = true;
      if (actor && actor.trim()) demoActor = actor.trim().slice(0, 40);
      addAudit('pin_set', '设置管理 PIN');
      return { ok: true, state: demoState() };
    },

    async clearSecurityPin(pin: string): Promise<SecurityResult> {
      if (!demoPin) return { ok: true, state: demoState() };
      if (String(pin ?? '') !== demoPin) {
        return { ok: false, error: 'PIN 不正确', state: demoState() };
      }
      demoPin = '';
      demoUnlocked = true;
      addAudit('pin_cleared', '清除管理 PIN');
      return { ok: true, state: demoState() };
    },

    async unlockSecurity(pin: string, actor?: string): Promise<SecurityResult> {
      if (!demoPin) {
        if (actor && actor.trim()) demoActor = actor.trim().slice(0, 40);
        return { ok: true, state: demoState() };
      }
      if (String(pin ?? '') !== demoPin) {
        addAudit('unlock_failed', 'PIN 不正确');
        return { ok: false, error: 'PIN 不正确', state: demoState() };
      }
      demoUnlocked = true;
      if (actor && actor.trim()) demoActor = actor.trim().slice(0, 40);
      addAudit('unlock', '解锁管理');
      return { ok: true, state: demoState() };
    },

    async lockSecurity(): Promise<SecurityState> {
      demoUnlocked = false;
      addAudit('lock', '锁定管理');
      return demoState();
    },

    async getAudit(limit?: number): Promise<AuditRecord[]> {
      const n = Math.max(1, Math.min(500, Number(limit) || 100));
      return clone(demoAudit.slice(0, n));
    },

    async testNotification(channel: WebhookChannel): Promise<NotificationTestResult> {
      if (!channel || !/^https?:\/\//i.test(channel.url ?? '')) {
        return { ok: false, error: 'Webhook 地址需以 http:// 或 https:// 开头' };
      }
      return { ok: true, status: 200 };
    },

    async openDataDir(): Promise<void> {
      // 演示模式没有本地数据目录；App 层会向用户提示
    },

    async resetVisionSession(): Promise<void> {
      // 与主进程 analyzer 对齐：停止/切换视频源时清空跟踪、确认计时与冷却状态，
      // 避免上一路画面的模拟持续时长被带到下一路。事件库与手动演示队列保持不动。
      conditions.clear();
      lastFired.clear();
      demoSceneBoxUntil.vehicle = 0;
      demoSceneBoxUntil.fire = 0;
      demoSceneBoxUntil.smoke = 0;
    },

    async startRtsp(url: string): Promise<RtspStartResult> {
      const trimmed = (url || '').trim();
      if (!/^rtsps?:\/\//i.test(trimmed)) {
        return { ok: false, error: 'RTSP 地址需以 rtsp:// 或 rtsps:// 开头（演示桩）。' };
      }
      if (/fail|error|invalid/i.test(trimmed)) {
        return { ok: false, error: '无法连接 RTSP 流：演示桩模拟连接失败，请检查地址后重试。' };
      }
      if (rtspTimer != null) {
        window.clearInterval(rtspTimer);
        rtspTimer = null;
      }
      rtspRunning = true;
      emitStatus({ running: true });
      const pushFrame = () => {
        if (!rtspRunning) return;
        const cam = activeCameraOf(config);
        const dataUrl = renderDemoFrameDataUrl(cam?.zones ?? [], Date.now(), 960, 540);
        if (!dataUrl) return;
        const frame: RtspFrame = {
          dataUrl,
          width: 960,
          height: 540,
          timestamp: Date.now(),
        };
        for (const cb of rtspFrameCallbacks) {
          try {
            cb(frame);
          } catch {
            /* 忽略回调异常 */
          }
        }
      };
      pushFrame();
      rtspTimer = window.setInterval(pushFrame, 130);
      return { ok: true };
    },

    async stopRtsp(): Promise<void> {
      if (rtspTimer != null) {
        window.clearInterval(rtspTimer);
        rtspTimer = null;
      }
      const wasRunning = rtspRunning;
      rtspRunning = false;
      if (wasRunning) emitStatus({ running: false });
    },

    onRtspFrame(callback: (frame: RtspFrame) => void): void {
      rtspFrameCallbacks.add(callback);
    },

    onRtspStatus(callback: (status: RtspStatus) => void): void {
      rtspStatusCallbacks.add(callback);
    },

    onEventsChanged(callback: () => void): void {
      eventsChangedCallback = callback;
    },

    onMuteShortcut(_callback: () => void): void {
      // 演示模式没有系统级快捷键
    },
  };

  return api;
}
