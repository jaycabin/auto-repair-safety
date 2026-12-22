/**
 * 安修卫士 — 共享类型契约
 * 主进程、预加载、渲染进程、视觉 worker 与测试都必须以本文件为准。
 */

export type RuleKey = 'helmet' | 'vest' | 'fall' | 'phone' | 'zone';
export type Severity = 'high' | 'medium' | 'low';
export type Sensitivity = 'low' | 'standard' | 'high';
export type Posture = 'standing' | 'walking' | 'sitting' | 'crouching' | 'bending' | 'lying' | 'unknown';
export type PpeState = 'ok' | 'missing' | 'unknown';
export type ReviewStatus = 'open' | 'confirmed' | 'false_positive';
export type ZoneKind = 'restricted' | 'undercar';
export type SourceType = 'webcam' | 'file' | 'rtsp';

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

export interface Zone {
  id: string;
  name: string;
  kind: ZoneKind;
  enabled: boolean;
  /** 归一化多边形顶点，按顺序首尾闭合 */
  points: NormalizedPoint[];
}

export interface RuleSettings {
  enabled: boolean;
  /** 条件持续多久后触发提醒（秒） */
  confirmSec: number;
  /** 同一人员+同一规则两次提醒的最小间隔（秒） */
  cooldownSec: number;
}

export type RuleSettingsMap = Record<RuleKey, RuleSettings>;

export interface CameraProfile {
  id: string;
  name: string;
  zones: Zone[];
  rules: RuleSettingsMap;
}

export interface GeneralSettings {
  /** 分析帧率（每秒送入模型的帧数），建议 1–5 */
  analysisFps: number;
  sensitivity: Sensitivity;
  audioEnabled: boolean;
  speechEnabled: boolean;
  showSkeleton: boolean;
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
  version: 1;
  activeCameraId: string;
  cameras: CameraProfile[];
  general: GeneralSettings;
  activeSource?: SourceConfig | null;
}

/* ------------------------------------------------------------------ */
/* 视觉原始结果（worker → 主进程）。坐标均为原图像素归一化到 0..1。     */
/* ------------------------------------------------------------------ */

export interface RawDetection {
  /** coco: person / cell phone；ppe: person / hat / nohat / vest / novest */
  model: 'coco' | 'ppe';
  label: string;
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
  trackId: number;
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
  /** 仅 listEvents / detect 返回值携带，持久化文件中只存 snapshotFile */
  snapshotDataUrl?: string;
  snapshotFile?: string;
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
  timings: Timings;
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
}

export interface ExportResult {
  saved: boolean;
  path?: string;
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

export interface AutoRepairApi {
  getAppInfo(): Promise<AppInfo>;
  getConfig(): Promise<AppConfig>;
  saveConfig(config: AppConfig): Promise<AppConfig>;
  detect(request: DetectRequest): Promise<DetectResult>;
  listEvents(): Promise<EventRecord[]>;
  updateEventReview(id: string, status: ReviewStatus, note?: string): Promise<EventRecord | null>;
  clearEvents(): Promise<void>;
  saveCsv(csv: string, defaultName: string): Promise<ExportResult>;
  openDataDir(): Promise<void>;
  /** 停止/切换视频源时重置主进程中的跟踪与确认计时，避免跨场景沿用旧轨迹 */
  resetVisionSession(): Promise<void>;
  /** RTSP 网络摄像头：主进程启动内置 FFmpeg 解码并推送帧 */
  startRtsp(url: string): Promise<RtspStartResult>;
  stopRtsp(): Promise<void>;
  /** 注册全局回调；在 App 根组件注册一次即可，不需要返回值 */
  onRtspFrame(callback: (frame: RtspFrame) => void): void;
  onRtspStatus(callback: (status: RtspStatus) => void): void;
}

/* worker 通信协议 */
export interface VisionWorkerRequest {
  id: number;
  jpeg: Uint8Array;
}

export interface VisionWorkerResponse {
  id: number;
  ok: boolean;
  error?: string;
  result?: VisionFrameResult;
}

/* 渲染层可选的 mock 检测结果类型 */
export interface MockDetection extends VisionFrameResult {}
