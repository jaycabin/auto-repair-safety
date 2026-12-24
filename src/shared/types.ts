/**
 * 安修卫士 — 共享类型契约
 * 主进程、预加载、渲染进程、视觉 worker 与测试都必须以本文件为准。
 */

/** 基础规则（PPE / 姿态 / 手机 / 禁区） */
export type CoreRuleKey = 'helmet' | 'vest' | 'fall' | 'phone' | 'zone';
/** 行为规则（默认关闭） */
export type BehaviorRuleKey = 'running' | 'sleeping' | 'climbing' | 'smoking';
/** v1.2 扩展规则（实验性，默认关闭）：护目镜/手套/口罩、人数超限、车辆接近、火焰、烟雾 */
export type ExtendedRuleKey = 'goggles' | 'gloves' | 'mask' | 'occupancy' | 'vehicle' | 'fire' | 'smoke';
export type RuleKey = CoreRuleKey | BehaviorRuleKey | ExtendedRuleKey;
/** 规则触发引擎：model=检测模型；heuristic=姿态/像素启发式；rule=几何/计数规则 */
export type RuleEngine = 'heuristic' | 'model' | 'rule';
/** 事件作用域：person=按人员轨迹触发；scene=场景级事件（不携带 trackId） */
export type RuleScope = 'person' | 'scene';
export type Severity = 'high' | 'medium' | 'low';
export type Sensitivity = 'low' | 'standard' | 'high';
/** 检测模型档位：标准（全部）、轻量（人员+PPE）、行为（人员+姿态） */
export type ModelProfile = 'standard' | 'lite' | 'behavior';
export type SpeechPolicy = 'all' | 'high';
export type Posture = 'standing' | 'walking' | 'sitting' | 'crouching' | 'bending' | 'lying' | 'unknown';
export type PpeState = 'ok' | 'missing' | 'unknown';
export type ReviewStatus = 'open' | 'confirmed' | 'false_positive';
export type ZoneKind = 'restricted' | 'undercar';
export type SourceType = 'webcam' | 'file' | 'rtsp';
export type FrameHealthState = 'ok' | 'black' | 'covered' | 'frozen';

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface NormalizedBox {
  /** 左上角 x，归一化 0..1 */
  x: number;
  /** 左上角 y，归一化 0..1 */
  y: number;
  /** 宽度，归一化 0..1 */
  w: number;
  /** 高度，归一化 0..1 */
  h: number;
}

export interface Keypoint {
  x: number;
  y: number;
  score: number;
}

/** 本地时间时段；days 0=周日…6=周六。start/end 为 HH:mm；end <= start 表示跨午夜。 */
export interface TimeWindow {
  days: number[];
  start: string;
  end: string;
}

export interface Zone {
  id: string;
  name: string;
  kind: ZoneKind;
  enabled: boolean;
  /** 归一化多边形顶点，按顺序首尾闭合 */
  points: NormalizedPoint[];
  /** 可选：仅在指定时段生效；缺省或空数组表示全天 */
  schedule?: TimeWindow[];
}

/** 规则数值参数：v1.2 仅 occupancy（limit）与 vehicle（proximity）使用。 */
export interface RuleParams {
  /** occupancy：画面内允许同时作业的最大人数（1..50，默认 4） */
  limit?: number;
  /** vehicle：行驶车辆与人员近似框的接近阈值（归一化，0.01..0.30，默认 0.06） */
  proximity?: number;
  /** 预留给后续扩展规则的数值参数 */
  [key: string]: number | undefined;
}

export interface RuleSettings {
  enabled: boolean;
  /** 条件持续多久后触发提醒（秒） */
  confirmSec: number;
  /** 同一人员+同一规则两次提醒的最小间隔（秒） */
  cooldownSec: number;
  /** 可选：仅在指定时段生效；缺省或空数组表示全天 */
  schedule?: TimeWindow[];
  /** 可选：规则数值参数；旧配置缺省时由 normalizeConfig/mergeRules 补齐默认值 */
  params?: RuleParams;
}

export interface ZoneTemplate {
  id: string;
  name: string;
  kind: ZoneKind;
  points: NormalizedPoint[];
}

export type RuleSettingsMap = Record<RuleKey, RuleSettings>;

export interface CameraProfile {
  id: string;
  name: string;
  zones: Zone[];
  rules: RuleSettingsMap;
  /** 该工位/摄像头最近一次使用的视频源；为空时回退到 AppConfig.activeSource */
  source?: SourceConfig | null;
}

export interface QuietHours {
  enabled: boolean;
  /** HH:mm，start > end 表示跨午夜 */
  start: string;
  end: string;
}

export interface GeneralSettings {
  /** 分析帧率（每秒送入模型的帧数），建议 1–5 */
  analysisFps: number;
  sensitivity: Sensitivity;
  audioEnabled: boolean;
  speechEnabled: boolean;
  showSkeleton: boolean;
  /** 提示音音量 0..1 */
  audioVolume: number;
  /** 中文语音音色（SpeechSynthesis voiceURI）；空字符串表示系统默认 */
  speechVoice: string;
  /** 语速 0.5..2 */
  speechRate: number;
  /** 语音播报范围：全部告警 / 仅高优先级（提示音不受影响） */
  speechPolicy: SpeechPolicy;
  /** 未处理告警重复提醒间隔（分钟），0 表示关闭 */
  repeatUnhandledMin: number;
  /** 免打扰时段：关闭提示音与语音 */
  quietHours: QuietHours;
  /** 检测模型档位 */
  modelProfile: ModelProfile;
}

/** 无人值守与值班窗口设置（主进程应用） */
export interface DutySettings {
  autoLaunch: boolean;
  minimizeToTray: boolean;
  alwaysOnTop: boolean;
  startFullscreen: boolean;
  /** 注册 Ctrl/Cmd+Shift+M 全局静音快捷键 */
  muteShortcut: boolean;
  /** 多工位轮巡（2–4 个工位轮流值守） */
  rotateCameras: boolean;
  /** 轮巡间隔（秒） */
  rotateSec: number;
}

export interface RetentionSettings {
  enabled: boolean;
  /** 保留天数 */
  days: number;
  /** 本地数据总量上限（MB） */
  maxStorageMb: number;
}

export interface WebhookChannel {
  id: string;
  name: string;
  provider: 'generic' | 'wecom' | 'dingtalk' | 'feishu';
  url: string;
  /** 可选：钉钉/飞书加签密钥 */
  secret?: string;
  enabled: boolean;
}

export interface NotificationSettings {
  enabled: boolean;
  /** 达到该严重级别及以上的新事件才推送 */
  minSeverity: Severity;
  /** 推送文字中是否附带事件详情（时间/工位/规则） */
  includeDetail: boolean;
  channels: WebhookChannel[];
}

export interface SourceConfig {
  type: SourceType;
  /** 展示用名称 */
  label?: string;
  /** webcam 设备 ID */
  deviceId?: string;
  /** 本地视频文件名（仅用于展示；浏览器安全限制下无法自动恢复文件句柄） */
  fileName?: string;
  /** RTSP 地址（预留） */
  url?: string;
}

export interface AppConfig {
  version: 2;
  activeCameraId: string;
  cameras: CameraProfile[];
  general: GeneralSettings;
  duty: DutySettings;
  retention: RetentionSettings;
  notifications: NotificationSettings;
  zoneTemplates?: ZoneTemplate[];
  activeSource?: SourceConfig | null;
}

/* ------------------------------------------------------------------ */
/* 视觉原始结果（worker → 主进程）。坐标均为原图像素归一化到 0..1。     */
/* ------------------------------------------------------------------ */

export interface RawDetection {
  /**
   * coco: person / cell phone / car / motorcycle / bus / truck（bicycle 可选）；
   * ppe: person / hat / nohat / vest / novest；
   * heuristic: 扩展规则的启发式证据，positive 标签如 goggles/glove/mask，
   *   negative 标签如 nogoggles/noglove/nomask，场景标签如 fire/smoke。
   */
  model: 'coco' | 'ppe' | 'heuristic';
  label: string;
  /** 0..1；启发式证据为规则内部归一化分数，具体阈值见 THRESHOLDS.heuristic */
  score: number;
  box: NormalizedBox;
}

export interface RawPose {
  score: number;
  box: NormalizedBox;
  /** 17 个 COCO 关键点，顺序：nose, l_eye, r_eye, l_ear, r_ear, l_shoulder, r_shoulder, l_elbow, r_elbow, l_wrist, r_wrist, l_hip, r_hip, l_knee, r_knee, l_ankle, r_ankle */
  keypoints: Keypoint[];
}

export interface VisionTimings {
  preprocessMs: number;
  detectMs: number;
  poseMs: number;
  totalMs: number;
}

export interface VisionFrameResult {
  width: number;
  height: number;
  detections: RawDetection[];
  poses: RawPose[];
  timings: VisionTimings;
}

/* ------------------------------------------------------------------ */
/* 融合后的每人状态 + 事件                                             */
/* ------------------------------------------------------------------ */

export interface PersonAnalysis {
  trackId: number;
  box: NormalizedBox;
  score: number;
  keypoints?: Keypoint[];
  posture: Posture;
  helmet: PpeState;
  vest: PpeState;
  /** 护目镜状态：ok=已佩戴；missing=明确未佩戴；unknown=不可判定/未启用/档位不支持 */
  goggles: PpeState;
  /** 防护手套状态：ok=已佩戴；missing=明确未佩戴；unknown=不可判定/未启用/档位不支持 */
  gloves: PpeState;
  /** 口罩状态：ok=已佩戴；missing=明确未佩戴；unknown=不可判定/未启用/档位不支持 */
  mask: PpeState;
  phone: boolean;
  restricted: boolean;
  underCar: boolean;
  inZones: string[];
}

export interface EventRecord {
  id: string;
  type: RuleKey;
  severity: Severity;
  cameraId: string;
  cameraName: string;
  /** 人员轨迹 ID；场景级事件（occupancy/fire/smoke）不携带 */
  trackId?: number;
  /** 条件首次出现时间 */
  startedAt: number;
  /** 实际发出提醒的时间 */
  triggeredAt: number;
  endedAt?: number;
  title: string;
  message: string;
  detail?: string;
  meta?: {
    zoneName?: string;
    zoneKind?: ZoneKind;
    confidence?: number;
    [key: string]: unknown;
  };
  reviewStatus: ReviewStatus;
  reviewNote?: string;
  reviewedAt?: number;
  reviewedBy?: string;
  /** 仅 listEvents / detect 返回值携带，持久化文件中只存 snapshotFile */
  snapshotDataUrl?: string;
  snapshotFile?: string;
  /** 事件前后短视频（WebM），仅持久化 clipFile；播放通过 getEventClip 懒加载 */
  clipFile?: string;
  clipReady?: boolean;
  clipDurationMs?: number;
  sampleSavedAt?: number;
}

export interface FrameHealth {
  state: FrameHealthState;
  /** 该异常连续出现的起始时间 */
  since?: number;
  /** 平均亮度 0..255 */
  luma?: number;
  /** 帧间变化量（越大变化越明显） */
  motion?: number;
  /** 画面检查消息（例如单帧读取失败） */
  detail?: string;
}

export interface Timings {
  inferenceMs: number;
  totalMs: number;
  /** 端到端（请求到返回）由 renderer 记录；可选 */
  roundTripMs?: number;
}

export interface DetectRequest {
  cameraId: string;
  frameId: string;
  /** data:image/jpeg;base64,... 或纯 base64 */
  jpegDataUrl: string;
  /** 发送时刻（Date.now()），用于对齐事件时间 */
  timestamp: number;
  /** 当前画面源类型；主进程据此决定画面冻结等检查策略 */
  source?: SourceType;
}

/** 场景框类型：vehicle=COCO 车辆检测；fire/smoke=启发式场景证据。 */
export type SceneBoxKind = 'vehicle' | 'fire' | 'smoke';

/**
 * 当前帧透传给渲染层的场景框（由 raw.detections 经启用规则/阈值/模型档位过滤得到）。
 * 供实时叠加层与标注视频逐帧绘制车辆、火焰、烟雾框；规则关闭时不会出现。
 */
export interface SceneBoxDetection {
  kind: SceneBoxKind;
  /** 原始检测标签：vehicle 为 car/motorcycle/bus/truck；fire/smoke 为 fire/smoke */
  label: string;
  /** 原始检测分数（未改写、不取整） */
  score: number;
  /** 归一化框（0..1），原样保留 */
  box: NormalizedBox;
}

export interface DetectResult {
  ok: boolean;
  error?: string;
  frameId: string;
  timestamp: number;
  width: number;
  height: number;
  persons: PersonAnalysis[];
  events: EventRecord[];
  /** 当前帧命中的场景框（车辆/火焰/烟雾）；无匹配或规则关闭时为 []；错误结果可缺省 */
  sceneBoxes?: SceneBoxDetection[];
  timings: Timings;
  /** 主进程的实时画面健康检查；无异常时可缺省 */
  frameHealth?: FrameHealth;
}

/* ------------------------------------------------------------------ */
/* 应用信息 / IPC API                                                   */
/* ------------------------------------------------------------------ */

export interface ModelInfo {
  name: string;
  file: string;
  description: string;
  source: string;
  license: string;
}

export interface PlatformCapabilities {
  /** 开机自启机制：Windows/macOS 使用登录项，Linux 使用 XDG autostart，开发模式/不支持时为 unsupported。 */
  autostart: 'login-item' | 'xdg-autostart' | 'unsupported';
  /** 当前是否已创建托盘图标（关闭到托盘生效的前提）。 */
  trayActive: boolean;
  /** 全局静音快捷键当前是否注册成功。 */
  muteShortcut: boolean;
  /** Linux 会话类型（x11 / wayland / tty），其他平台为 null。 */
  sessionType: string | null;
}

export interface AppInfo {
  appName: string;
  version: string;
  isPackaged: boolean;
  platform: string;
  dataDir: string;
  eventsDir: string;
  modelsDir: string;
  models: ModelInfo[];
  disclaimer: string;
  capabilities?: PlatformCapabilities;
}

export interface ExportResult {
  saved: boolean;
  path?: string;
  error?: string;
  canceled?: boolean;
}

/* ------------------------------------------------------------------ */
/* 复核 / 样本 / 留存备份 / 安全与审计                                  */
/* ------------------------------------------------------------------ */

export interface EventReviewChange {
  id: string;
  status: ReviewStatus;
  note?: string;
}

export interface EventReviewBatchResult {
  updated: EventRecord[];
  missing: string[];
}

export interface StorageInfo {
  dataDir: string;
  events: number;
  snapshots: number;
  clips: number;
  samples: number;
  snapshotsBytes: number;
  clipsBytes: number;
  samplesBytes: number;
  auditBytes: number;
  totalBytes: number;
  retention: RetentionSettings;
}

export interface RetentionRunResult {
  removedEvents: number;
  removedSnapshots: number;
  removedClips: number;
  freedBytes: number;
  remainingEvents: number;
  ranAt: number;
}

export interface BackupExportResult extends ExportResult {
  events?: number;
  snapshots?: number;
  clips?: number;
  bytes?: number;
}

export interface BackupImportResult {
  imported: boolean;
  canceled?: boolean;
  error?: string;
  config?: AppConfig;
  eventsCount?: number;
}

export interface SampleSummary {
  count: number;
  bytes: number;
  lastAt?: number;
}

export interface AddSampleResult {
  saved: boolean;
  id?: string;
  count?: number;
  error?: string;
}

export interface ClearSamplesResult {
  cleared: boolean;
  removed: number;
  error?: string;
}

export interface SecurityState {
  pinSet: boolean;
  unlocked: boolean;
  actor: string;
}

export interface SecurityResult {
  ok: boolean;
  error?: string;
  state?: SecurityState;
}

export interface AuditRecord {
  id: string;
  at: number;
  actor: string;
  action: string;
  detail?: string;
}

export interface NotificationTestResult {
  ok: boolean;
  status?: number;
  error?: string;
}

/** 主进程解码 RTSP 后推送到渲染层的帧 */
export interface RtspFrame {
  dataUrl: string;
  width: number;
  height: number;
  timestamp: number;
}

export interface RtspStartResult {
  ok: boolean;
  error?: string;
}

export interface RtspStatus {
  running: boolean;
  error?: string;
}

export interface JsonOpenResult {
  opened: boolean;
  canceled?: boolean;
  data?: string;
  path?: string;
  error?: string;
}

export interface AutoRepairApi {
  getAppInfo(): Promise<AppInfo>;
  getConfig(): Promise<AppConfig>;
  saveConfig(config: AppConfig): Promise<AppConfig>;
  detect(request: DetectRequest): Promise<DetectResult>;
  listEvents(): Promise<EventRecord[]>;
  updateEventReview(id: string, status: ReviewStatus, note?: string): Promise<EventRecord | null>;
  /** 批量复核（同一批共享状态；逐条可不同）；返回实际更新与缺失的 id */
  updateEventReviews(changes: EventReviewChange[]): Promise<EventReviewBatchResult>;
  /** 懒加载事件的短视频 data URL；没有片段返回 null */
  getEventClip(id: string): Promise<string | null>;
  clearEvents(): Promise<void>;
  saveCsv(csv: string, defaultName: string): Promise<ExportResult>;
  saveJson(json: string, defaultName: string): Promise<ExportResult>;
  /**
   * 导出标注视频：buffer 为渲染层录制的 WebM（ArrayBuffer 或 Uint8Array），
   * 主进程转码为 H.264 MP4 后保存（带默认文件名）。实现见主进程/preload（T3）。
   */
  exportAnnotatedVideo(buffer: ArrayBuffer | Uint8Array, defaultName: string): Promise<ExportResult>;
  openJson(): Promise<JsonOpenResult>;
  openDataDir(): Promise<void>;

  /* 留存与备份 */
  getStorageInfo(): Promise<StorageInfo>;
  runRetention(): Promise<RetentionRunResult>;
  exportBackup(): Promise<BackupExportResult>;
  importBackup(): Promise<BackupImportResult>;

  /* 误报样本库 */
  getSampleSummary(): Promise<SampleSummary>;
  addMisreportSample(eventId: string, note?: string): Promise<AddSampleResult>;
  exportMisreportSamples(): Promise<ExportResult>;
  clearMisreportSamples(): Promise<ClearSamplesResult>;

  /* 管理锁定与审计 */
  getSecurityState(): Promise<SecurityState>;
  setSecurityPin(pin: string, currentPin?: string, actor?: string): Promise<SecurityResult>;
  clearSecurityPin(pin: string): Promise<SecurityResult>;
  unlockSecurity(pin: string, actor?: string): Promise<SecurityResult>;
  lockSecurity(): Promise<SecurityState>;
  getAudit(limit?: number): Promise<AuditRecord[]>;

  /* 通知集成 */
  testNotification(channel: WebhookChannel): Promise<NotificationTestResult>;

  /** 停止/切换视频源时重置主进程中的跟踪与确认计时，避免跨场景沿用旧轨迹 */
  resetVisionSession(): Promise<void>;
  /** RTSP 网络摄像头：主进程启动内置 FFmpeg 解码并推送帧 */
  startRtsp(url: string): Promise<RtspStartResult>;
  stopRtsp(): Promise<void>;
  /** 注册全局回调；在 App 根组件注册一次即可，不需要返回值 */
  onRtspFrame(callback: (frame: RtspFrame) => void): void;
  onRtspStatus(callback: (status: RtspStatus) => void): void;
  /** 事件在后台更新（例如短视频编码完成、留存清理）时通知界面刷新 */
  onEventsChanged(callback: () => void): void;
  /** 全局静音快捷键触发时通知界面切换运行期静音 */
  onMuteShortcut(callback: () => void): void;
}

/* worker 通信协议 */
export interface VisionWorkerRequest {
  id: number;
  jpeg: Uint8Array;
  /**
   * 当前启用的扩展规则列表（仅 goggles/gloves/mask/occupancy/vehicle/fire/smoke 有意义）。
   * worker 仅对列出的规则计算启发式证据（goggles/gloves/mask 与 fire/smoke）；
   * 缺省或空数组表示不运行启发式扩展检测。occupancy 只由分析器计数，worker 不处理。
   */
  enabledExtendedRules?: ExtendedRuleKey[];
}

/**
 * 主进程 → worker：重置时序启发式状态（切换画面源、重置会话或关闭扩展规则时发送）。
 * 无需 jpeg；worker 以 { id, ok: true } 确认，不带 result。
 */
export interface VisionWorkerResetRequest {
  id: number;
  kind: 'reset';
  /** 可选：仅重置这些扩展规则；缺省重置全部 */
  enabledExtendedRules?: ExtendedRuleKey[];
}

export interface VisionWorkerResponse {
  id: number;
  ok: boolean;
  error?: string;
  result?: VisionFrameResult;
}

/* 渲染层可选的 mock 检测结果类型 */
export interface MockDetection extends VisionFrameResult {}
