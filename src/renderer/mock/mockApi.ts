import {
  APP_NAME,
  APP_VERSION,
  POSTURE_LABELS,
  RULE_META,
  normalizeConfig,
  createDefaultConfig,
} from '../../shared/defaults';
import type {
  AppConfig,
  AppInfo,
  AutoRepairApi,
  DetectRequest,
  DetectResult,
  EventRecord,
  ExportResult,
  PersonAnalysis,
  ReviewStatus,
  RtspFrame,
  RtspStartResult,
  RtspStatus,
  RuleKey,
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

  let rtspRunning = false;
  let rtspTimer: number | null = null;
  const rtspFrameCallbacks = new Set<(frame: RtspFrame) => void>();
  const rtspStatusCallbacks = new Set<(status: RtspStatus) => void>();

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
    trackId: number,
    cameraId: string,
    cameraName: string,
    startedAt: number,
    triggeredAt: number,
    snapshot: string | undefined,
    detail: string,
    confidence: number,
    extra: { zoneName?: string; zoneKind?: ZoneKind; posture?: string; manual?: boolean } = {},
  ): EventRecord {
    const meta = RULE_META[type];
    const event: EventRecord = {
      id: `demo-evt-${triggeredAt.toString(36)}-${(++eventSeq).toString(36)}`,
      type,
      severity: meta.severity,
      cameraId,
      cameraName,
      trackId,
      startedAt,
      triggeredAt,
      title: meta.label,
      message: meta.speech,
      detail,
      meta: {
        confidence,
        ...(extra.zoneName ? { zoneName: extra.zoneName } : {}),
        ...(extra.posture ? { posture: extra.posture } : {}),
        ...(extra.manual ? { manual: true } : {}),
      },
      reviewStatus: 'open',
      snapshotDataUrl: snapshot,
    };
    if (extra.zoneName) event.meta = { ...event.meta, zoneName: extra.zoneName, zoneKind: extra.zoneKind ?? 'restricted' };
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
    const snapshot = renderDemoFrameDataUrl(cam.zones, now, 960, 540) ?? undefined;
    const trackByType: Record<RuleKey, number> = { helmet: 12, vest: 27, fall: 41, phone: 35, zone: 58 };
    const postureByType: Record<RuleKey, string> = {
      helmet: 'walking',
      vest: 'standing',
      fall: 'lying',
      phone: 'crouching',
      zone: 'standing',
    };
    const restricted = cam.zones.find((z) => z.enabled !== false && z.kind === 'restricted');
    const extra: { zoneName?: string; zoneKind?: ZoneKind; posture?: string; manual?: boolean } = {
      posture: postureByType[type],
      manual: true,
    };
    if (type === 'zone') {
      extra.zoneName = restricted?.name ?? '演示禁区';
      extra.zoneKind = 'restricted';
    }
    const meta = RULE_META[type];
    const event = makeEvent(
      type,
      trackByType[type],
      cam.id,
      cam.name,
      now - Math.max(600, Math.round((rule?.confirmSec ?? 1) * 1000)),
      now,
      snapshot,
      `演示告警 · 手动触发（不经过模型推理） · 人员 #${trackByType[type]} · 姿态：${POSTURE_LABELS[postureByType[type]] ?? '识别中'}${extra.zoneName ? ` · 区域：${extra.zoneName}` : ''}`,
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
      };
    },

    async getConfig(): Promise<AppConfig> {
      return clone(config);
    },

    async saveConfig(next: AppConfig): Promise<AppConfig> {
      config = normalizeConfig(next);
      persistDemoConfig(config);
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
        extra: { zoneName?: string; zoneKind?: ZoneKind } = {},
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
            },
          ),
        );
      };

      for (const actor of actors) {
        consider(actor, 'helmet', actor.helmet === 'missing');
        consider(actor, 'vest', actor.vest === 'missing');
        consider(actor, 'fall', actor.posture === 'lying' && !actor.underCar);
        consider(actor, 'phone', actor.phone);
        consider(actor, 'zone', actor.restricted, { zoneKind: 'restricted' });
      }
      for (const key of [...conditions.keys()]) {
        if (!touched.has(key)) conditions.delete(key);
      }
      for (const event of emitted) addEvent(event);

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
      const pending = pendingEvents.find((event) => event.id === id);
      if (pending) {
        pending.reviewStatus = status;
        if (note !== undefined) pending.reviewNote = note;
      }
      return clone(target);
    },

    async clearEvents(): Promise<void> {
      events = [];
      pendingEvents.length = 0;
      conditions.clear();
      lastFired.clear();
    },

    async saveCsv(csv: string, defaultName: string): Promise<ExportResult> {
      try {
        if (typeof document === 'undefined') return { saved: false, error: '当前环境不支持文件下载' };
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = defaultName;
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
        return { saved: true, path: `演示模式 · 浏览器下载/${defaultName}` };
      } catch (error) {
        return {
          saved: false,
          error: error instanceof Error ? error.message : '触发浏览器下载失败',
        };
      }
    },

    async openDataDir(): Promise<void> {
      // 演示模式没有本地数据目录；App 层会向用户提示
    },

    async resetVisionSession(): Promise<void> {
      // 与主进程 analyzer 对齐：停止/切换视频源时清空跟踪、确认计时与冷却状态，
      // 避免上一路画面的模拟持续时长被带到下一路。事件库与手动演示队列保持不动。
      conditions.clear();
      lastFired.clear();
    },

    async startRtsp(url: string): Promise<RtspStartResult> {
      const trimmed = (url || '').trim();
      if (!/^rtsp:\/\//i.test(trimmed)) {
        return { ok: false, error: 'RTSP 地址需以 rtsp:// 开头（演示桩）。' };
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
  };

  return api;
}
