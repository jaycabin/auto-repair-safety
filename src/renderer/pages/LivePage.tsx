import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ChangeEvent, MouseEvent } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  BellRing,
  Camera,
  Check,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Crosshair,
  Eraser,
  Film,
  FlaskConical,
  History,
  ImageOff,
  Layers,
  LoaderCircle,
  MapPin,
  Maximize2,
  Minimize2,
  MonitorPlay,
  MousePointer2,
  Play,
  Plus,
  RadioTower,
  RefreshCw,
  Save,
  ShieldCheck,
  Smartphone,
  Square,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  Video,
  Wrench,
  X,
} from 'lucide-react';
import { RULE_KEYS, RULE_META, SENSITIVITY_LABELS } from '../../shared/defaults';
import type {
  AppConfig,
  CameraProfile,
  EventRecord,
  NormalizedPoint,
  RuleKey,
  Zone,
  ZoneKind,
} from '../../shared/types';
import type { PageKey, ToastKind } from '../appTypes';
import type { MonitorController, SourceMode } from '../hooks/useMonitor';
import {
  ConfirmDialog,
} from '../components/ConfirmDialog';
import { LiveOverlay } from '../components/LiveOverlay';
import {
  EmptyState,
  InlineNotice,
  PageHeader,
  ReviewBadge,
  RULE_ICON,
  Spinner,
  ZoneKindBadge,
  sortBySeverity,
} from '../components/ui';
import {
  ZONE_KIND_LABEL,
  clamp01,
  formatShortDateTime,
  friendlyError,
  genId,
  isToday,
  ruleMeta,
} from '../lib/format';

export interface LivePageProps {
  active: boolean;
  isDemo: boolean;
  config: AppConfig;
  camera: CameraProfile;
  events: EventRecord[];
  eventsLoading: boolean;
  eventsError: string | null;
  monitor: MonitorController;
  editRequest: number;
  notify: (kind: ToastKind, message: string) => void;
  saveZones: (zones: Zone[]) => Promise<AppConfig>;
  renameCamera: (name: string) => Promise<AppConfig>;
  onDemoEvent: (type: RuleKey) => void;
  navigate: (page: PageKey) => void;
  onRefreshEvents: () => void;
}

const SOURCE_TABS: Array<{ mode: SourceMode; label: string; icon: LucideIcon; iconTestId: string }> = [
  { mode: 'webcam', label: '本机摄像头', icon: Camera, iconTestId: 'source-tab-webcam' },
  { mode: 'file', label: '本地视频', icon: Film, iconTestId: 'source-tab-file' },
  { mode: 'rtsp', label: 'RTSP', icon: RadioTower, iconTestId: 'source-tab-rtsp' },
  { mode: 'demo', label: '演示画面', icon: FlaskConical, iconTestId: 'source-tab-demo' },
];

const DEMO_TRIGGERS: Array<{
  type: RuleKey;
  label: string;
  icon: LucideIcon;
  severity: 'high' | 'medium' | 'low';
}> = [
  { type: 'fall', label: '跌倒', icon: TriangleAlert, severity: 'high' },
  { type: 'helmet', label: '安全帽', icon: RULE_ICON.helmet, severity: 'medium' },
  { type: 'phone', label: '手机', icon: Smartphone, severity: 'low' },
  { type: 'zone', label: '禁区', icon: MapPin, severity: 'high' },
];

export function LivePage({
  active,
  isDemo,
  config,
  camera,
  events,
  eventsLoading,
  eventsError,
  monitor,
  editRequest,
  notify,
  saveZones,
  renameCamera,
  onDemoEvent,
  navigate,
  onRefreshEvents,
}: LivePageProps) {
  const [editing, setEditing] = useState(false);
  const [editKind, setEditKind] = useState<ZoneKind>('restricted');
  const [editName, setEditName] = useState('');
  const [draftPoints, setDraftPoints] = useState<NormalizedPoint[]>([]);
  const [editSnapshot, setEditSnapshot] = useState<string | null>(null);
  const [savingZone, setSavingZone] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<Zone | null>(null);
  const [deletingZone, setDeletingZone] = useState(false);
  const [nameInput, setNameInput] = useState(camera.name);
  const [savingName, setSavingName] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const stageViewportRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastEditRequestRef = useRef(0);
  const editingRef = useRef(false);
  editingRef.current = editing;

  useEffect(() => {
    setNameInput(camera.name);
  }, [camera.name]);

  const closeEditor = useCallback(() => {
    editingRef.current = false;
    setEditing(false);
    setDraftPoints([]);
    setEditSnapshot(null);
    setSavingZone(false);
    monitor.setDetectionPaused(false);
  }, [monitor.setDetectionPaused]);

  const openEditor = useCallback(() => {
    if (editingRef.current) return;
    if (!monitor.running) {
      notify('info', '请先启动视频源（演示模式可启动演示画面），再在画面上编辑区域。');
      return;
    }
    const snapshot = monitor.captureSnapshot();
    const nextKind: ZoneKind = 'restricted';
    setEditSnapshot(snapshot);
    setEditKind(nextKind);
    setEditName(`${ZONE_KIND_LABEL[nextKind]} ${camera.zones.filter((z) => z.kind === nextKind).length + 1}`);
    setDraftPoints([]);
    editingRef.current = true;
    setEditing(true);
    monitor.setDetectionPaused(true);
    if (!snapshot) {
      notify('info', '未能截取当前画面，将直接以实时画面作为区域编辑底图。');
    }
  }, [camera.zones, monitor, notify]);

  /* 离开实时监控页时自动退出编辑，恢复检测 */
  useEffect(() => {
    if (!active && editingRef.current) {
      closeEditor();
    }
  }, [active, closeEditor]);

  /* 视频源意外中断时退出编辑 */
  useEffect(() => {
    if (editing && !monitor.running) {
      editingRef.current = false;
      setEditing(false);
      setEditSnapshot(null);
      setDraftPoints([]);
      monitor.setDetectionPaused(false);
      notify('info', '视频源已停止，已退出区域编辑。');
    }
  }, [editing, monitor, notify]);

  /* 从规则与区域页跳转进入编辑 */
  useEffect(() => {
    if (!editRequest || editRequest === lastEditRequestRef.current) return;
    lastEditRequestRef.current = editRequest;
    if (!active) return;
    if (monitor.running) {
      openEditor();
    } else {
      notify('info', '请先启动视频源，再在实时画面上点击「编辑区域」。');
    }
  }, [editRequest, active, monitor.running, openEditor, notify]);

  /* 全屏状态同步 */
  useEffect(() => {
    const onChange = () => {
      setFullscreen(Boolean(stageViewportRef.current && document.fullscreenElement === stageViewportRef.current));
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await stageViewportRef.current?.requestFullscreen();
      }
    } catch {
      notify('info', '当前环境不支持全屏显示。');
    }
  }, [notify]);

  /* 编辑时键盘快捷键 */
  useEffect(() => {
    if (!editing) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeEditor();
        return;
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
        ) {
          return;
        }
        event.preventDefault();
        setDraftPoints((prev) => prev.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, closeEditor]);

  const handleStageClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!editing) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = clamp01((event.clientX - rect.left) / rect.width);
    const y = clamp01((event.clientY - rect.top) / rect.height);
    setDraftPoints((prev) => [...prev, { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 }]);
  };

  const changeEditKind = (kind: ZoneKind) => {
    setEditKind(kind);
    setEditName((prev) => {
      const trimmed = prev.trim();
      if (trimmed && !/^(禁区|车下作业区) \d+$/.test(trimmed)) return prev;
      return `${ZONE_KIND_LABEL[kind]} ${camera.zones.filter((z) => z.kind === kind).length + 1}`;
    });
  };

  const handleSaveZone = async () => {
    if (draftPoints.length < 3 || savingZone) return;
    const defaultName = `${ZONE_KIND_LABEL[editKind]} ${camera.zones.filter((z) => z.kind === editKind).length + 1}`;
    const name = editName.trim() || defaultName;
    const zone: Zone = {
      id: genId('zone'),
      name,
      kind: editKind,
      enabled: true,
      points: draftPoints.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) })),
    };
    setSavingZone(true);
    try {
      await saveZones([...camera.zones, zone]);
      editingRef.current = false;
      setEditing(false);
      setDraftPoints([]);
      setEditSnapshot(null);
      monitor.setDetectionPaused(false);
      notify('success', `区域「${name}」已保存到当前摄像头，检测已恢复。`);
    } catch (error) {
      notify('error', `保存区域失败：${friendlyError(error)}`);
    } finally {
      setSavingZone(false);
    }
  };

  const handleDeleteZone = async () => {
    if (!pendingDelete || deletingZone) return;
    setDeletingZone(true);
    try {
      const target = pendingDelete;
      await saveZones(camera.zones.filter((z) => z.id !== target.id));
      setPendingDelete(null);
      notify('success', `区域「${target.name}」已删除。`);
    } catch (error) {
      notify('error', `删除区域失败：${friendlyError(error)}`);
    } finally {
      setDeletingZone(false);
    }
  };

  const saveCameraName = async () => {
    const next = nameInput.trim();
    if (!next) {
      notify('error', '摄像头名称不能为空。');
      return;
    }
    if (next === camera.name || savingName) return;
    setSavingName(true);
    try {
      await renameCamera(next);
      notify('success', `摄像头名称已保存为「${next}」。`);
    } catch (error) {
      notify('error', `保存摄像头名称失败：${friendlyError(error)}`);
    } finally {
      setSavingName(false);
    }
  };

  const handleFilePicked = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void monitor.selectFile(file);
    event.target.value = '';
  };

  /* 派生统计数据 */
  const sortedEvents = useMemo(
    () => [...events].sort((a, b) => b.triggeredAt - a.triggeredAt),
    [events],
  );
  const todayEvents = useMemo(() => sortedEvents.filter((e) => isToday(e.triggeredAt)), [sortedEvents]);
  const todayOpen = todayEvents.filter((e) => e.reviewStatus === 'open').length;
  const todayHigh = todayEvents.filter((e) => e.severity === 'high').length;
  const todayConfirmed = todayEvents.filter((e) => e.reviewStatus === 'confirmed').length;
  const typeCounts = useMemo(() => {
    const counts: Record<RuleKey, number> = { helmet: 0, vest: 0, fall: 0, phone: 0, zone: 0 };
    for (const event of todayEvents) counts[event.type] += 1;
    return counts;
  }, [todayEvents]);
  const recentEvents = sortedEvents.slice(0, 4);
  const enabledRuleCount = RULE_KEYS.filter((key) => camera.rules[key]?.enabled).length;

  const recentAlertEvent = useMemo(
    () => (events.length ? sortBySeverity(events).slice(0, 1)[0] : null),
    [events],
  );

  /* 交互派生状态 */
  const needFile = monitor.sourceMode === 'file' && !monitor.fileName;
  const needRtsp = monitor.sourceMode === 'rtsp' && !monitor.rtspUrl.trim();
  const controlsLocked = monitor.starting || editing;
  const startDisabled =
    monitor.starting ||
    editing ||
    (!monitor.running && (needFile || needRtsp || (monitor.sourceMode === 'demo' && !isDemo)));
  const startTitle = editing
    ? '请先完成或取消区域编辑'
    : monitor.running
      ? '停止监测并释放视频源'
      : needFile
        ? '请先选择本地视频文件'
        : needRtsp
          ? '请输入 RTSP 地址'
          : '启动视频源并开始分析';

  const showVideo = (monitor.sourceMode === 'webcam' || monitor.sourceMode === 'file') && monitor.running;
  const showRtsp = monitor.sourceMode === 'rtsp' && monitor.running && Boolean(monitor.rtspFrame);
  const showDemo = monitor.sourceMode === 'demo' && monitor.running;
  const showOverlay = monitor.running || editing;
  const showWaitingRtsp = monitor.running && monitor.sourceMode === 'rtsp' && !monitor.rtspFrame;

  const stageStyle = {
    '--stage-ar': String(monitor.frameSize.width / Math.max(1, monitor.frameSize.height)),
  } as CSSProperties;

  const availableTabs = SOURCE_TABS.filter((tab) => tab.mode !== 'demo' || isDemo);
  const sourceMode = monitor.sourceMode;

  const handleEmptyCta = () => {
    if (sourceMode === 'file' && !monitor.fileName) {
      fileInputRef.current?.click();
      return;
    }
    if (sourceMode === 'rtsp' && !monitor.rtspUrl.trim()) {
      const input = document.getElementById('rtsp-url') as HTMLInputElement | null;
      input?.focus();
      notify('info', '请输入 RTSP 地址后再开始监测。');
      return;
    }
    void monitor.start();
  };

  const emptyCtaLabel =
    sourceMode === 'demo'
      ? '启动演示画面'
      : sourceMode === 'file'
        ? monitor.fileName
          ? '播放本地视频'
          : '选择本地视频'
        : sourceMode === 'rtsp'
          ? '连接 RTSP 并开始监测'
          : '启动本机摄像头';

  return (
    <div className="page live-page" data-testid="page-live">
      <PageHeader
        eyebrow="LIVE MONITORING · 01"
        title="实时监控"
        description="单路实时监测 · 按分析帧率抽取 640px JPEG 送入本地模型 · 仅保留事件快照，不录连续视频"
        actions={
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate('events')}>
            <BellRing size={15} aria-hidden="true" />
            事件中心
            {todayOpen > 0 ? <span className="count-pill">{todayOpen}</span> : null}
          </button>
        }
      />

      {isDemo ? (
        <div className="demo-strip" data-testid="demo-strip">
          <FlaskConical size={15} aria-hidden="true" />
          <span>
            <strong>演示模式</strong>
            ：当前使用合成车间画面与模拟检测 / 事件，不连接真实摄像头、模型与数据目录。真实 Electron
            环境会自动使用 window.autoRepairAPI。
          </span>
        </div>
      ) : null}

      <div className="card control-deck">
        <div className="deck-row deck-row-main">
          <div className="source-tabs" role="group" aria-label="视频源选择">
            {availableTabs.map((tab) => {
              const Icon = tab.icon;
              const selected = sourceMode === tab.mode;
              return (
                <button
                  key={tab.mode}
                  type="button"
                  className={`source-tab ${selected ? 'is-active' : ''}`}
                  aria-pressed={selected}
                  data-testid={tab.iconTestId}
                  onClick={() => void monitor.changeSourceMode(tab.mode)}
                  disabled={controlsLocked}
                  title={
                    monitor.running && !selected
                      ? `切换到${tab.label}会先停止当前监测`
                      : `选择${tab.label}`
                  }
                >
                  <Icon size={15} aria-hidden="true" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="source-slot">
            {sourceMode === 'webcam' ? (
              <div className="source-inline">
                <div className="select-wrap">
                  <Camera size={14} className="select-icon" aria-hidden="true" />
                  <select
                    className="select"
                    aria-label="选择摄像头设备"
                    value={monitor.deviceId}
                    onChange={(event) => void monitor.selectDevice(event.target.value)}
                    disabled={monitor.starting || editing}
                  >
                    <option value="">默认摄像头</option>
                    {monitor.devices.map((device, index) => (
                      <option key={device.deviceId || `device-${index}`} value={device.deviceId}>
                        {device.label || `摄像头 ${index + 1}`}
                      </option>
                    ))}
                    {monitor.deviceId && !monitor.devices.some((d) => d.deviceId === monitor.deviceId) ? (
                      <option value={monitor.deviceId}>当前摄像头</option>
                    ) : null}
                  </select>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => void monitor.refreshDevices()}
                  title="刷新摄像头列表"
                  aria-label="刷新摄像头列表"
                  disabled={monitor.starting || editing}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                </button>
                {monitor.running ? (
                  <span className="source-note">切换摄像头会自动重连</span>
                ) : null}
              </div>
            ) : null}

            {sourceMode === 'file' ? (
              <div className="source-inline">
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={monitor.starting || editing}
                >
                  <Upload size={14} aria-hidden="true" />
                  选择视频文件
                </button>
                {monitor.fileName ? (
                  <span className="file-chip" title={monitor.fileName}>
                    <Film size={13} aria-hidden="true" />
                    {monitor.fileName}
                  </span>
                ) : (
                  <span className="source-note">未选择文件（支持浏览器可播放的 MP4 / WebM 等）</span>
                )}
              </div>
            ) : null}

            {sourceMode === 'rtsp' ? (
              <div className="source-inline source-inline-rtsp">
                <div className="input-with-icon">
                  <RadioTower size={14} aria-hidden="true" />
                  <input
                    id="rtsp-url"
                    type="url"
                    className="input"
                    value={monitor.rtspUrl}
                    onChange={(event) => monitor.setRtspUrl(event.target.value)}
                    placeholder="rtsp://user:pass@192.168.1.10:554/stream1"
                    aria-label="RTSP 地址"
                    spellCheck={false}
                    readOnly={monitor.running || monitor.starting || editing}
                    disabled={editing}
                  />
                </div>
                {monitor.rtspState === 'connecting' ? (
                  <span className="source-note">
                    <Spinner size={12} /> 连接中…
                  </span>
                ) : monitor.running && sourceMode === 'rtsp' ? (
                  <span className="source-note">
                    {monitor.rtspFrame ? '视频流已连接' : '等待视频帧…'}
                  </span>
                ) : (
                  <span className="source-note">本机 FFmpeg 解码；演示模式为模拟视频流</span>
                )}
              </div>
            ) : null}

            {sourceMode === 'demo' ? (
              <div className="source-inline">
                <span className="source-note source-note-demo">
                  <FlaskConical size={14} aria-hidden="true" />
                  合成车间画面与模拟人员；检测框、事件与告警均为演示数据。
                </span>
              </div>
            ) : null}
          </div>

          <div className="deck-start">
            <button
              type="button"
              data-testid="start-monitor"
              className={`btn btn-monitor ${monitor.running ? 'is-stop' : 'is-start'}`}
              onClick={() => {
                if (monitor.running) void monitor.stop();
                else void monitor.start();
              }}
              disabled={startDisabled}
              title={startTitle}
            >
              {monitor.starting ? (
                <LoaderCircle size={16} className="spin" aria-hidden="true" />
              ) : monitor.running ? (
                <Square size={14} fill="currentColor" aria-hidden="true" />
              ) : (
                <Play size={15} fill="currentColor" aria-hidden="true" />
              )}
              {monitor.starting ? '启动中…' : monitor.running ? '停止监测' : '开始监测'}
            </button>
          </div>
        </div>

        <div className="deck-row deck-row-sub">
          <div className="camera-name-field">
            <label htmlFor="camera-name-input" className="field-label">
              摄像头名称
            </label>
            <input
              id="camera-name-input"
              data-testid="camera-name-input"
              className="input input-name"
              value={nameInput}
              onChange={(event) => setNameInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void saveCameraName();
                }
              }}
              maxLength={24}
              placeholder="例如：1 号工位"
              aria-label="摄像头名称"
            />
            <button
              type="button"
              data-testid="camera-name-save"
              className="btn btn-sm btn-outline"
              onClick={() => void saveCameraName()}
              disabled={savingName || !nameInput.trim() || nameInput.trim() === camera.name}
              title={nameInput.trim() === camera.name ? '名称未修改' : '保存摄像头名称'}
            >
              {savingName ? (
                <Spinner size={13} />
              ) : nameInput.trim() === camera.name ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Save size={14} aria-hidden="true" />
              )}
              保存名称
            </button>
          </div>

          <div className="deck-hint">
            <span className="deck-hint-item">
              <ShieldCheck size={13} aria-hidden="true" />
              规则 {enabledRuleCount}/5 开启
            </span>
            <span className="deck-hint-item">
              <Video size={13} aria-hidden="true" />
              分析 {config.general.analysisFps} FPS
            </span>
            <span className="deck-hint-item">
              灵敏度：{SENSITIVITY_LABELS[config.general.sensitivity]}
            </span>
          </div>

          {isDemo ? (
            <div className="demo-actions" role="group" aria-label="演示告警触发">
              <span className="demo-actions-label">
                <FlaskConical size={13} aria-hidden="true" />
                演示告警
              </span>
              {DEMO_TRIGGERS.map((trigger) => {
                const Icon = trigger.icon;
                return (
                  <button
                    key={trigger.type}
                    type="button"
                    data-testid={`demo-trigger-${trigger.type}`}
                    className={`demo-trigger sev-${trigger.severity}`}
                    onClick={() => onDemoEvent(trigger.type)}
                    title={`立即生成一条「${ruleMeta(trigger.type).label}」模拟告警（${trigger.severity === 'high' ? '高' : trigger.severity === 'medium' ? '中' : '低'}优先级），用于验证横幅、声音与事件流程`}
                  >
                    <Icon size={13} aria-hidden="true" />
                    {trigger.label}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>

      {(monitor.sourceError || monitor.detectError) && (
        <div className="live-notices">
          {monitor.sourceError ? (
            <InlineNotice
              tone="error"
              onClose={monitor.clearSourceError}
              action={
                !monitor.running && !monitor.starting ? (
                  <button
                    type="button"
                    className="btn btn-xs btn-outline"
                    onClick={() => void monitor.start()}
                    disabled={editing}
                  >
                    重试
                  </button>
                ) : null
              }
            >
              <strong>视频源错误：</strong>
              {monitor.sourceError}
            </InlineNotice>
          ) : null}
          {monitor.detectError ? (
            <InlineNotice tone="warning">
              <strong>检测异常：</strong>
              {monitor.detectError}
              <span className="notice-hint"> 检测结果可能不是最新，请检查主进程与模型文件。</span>
            </InlineNotice>
          ) : null}
        </div>
      )}

      <div className="live-grid">
        <section className="card stage-card" aria-label="实时画面">
          <header className="stage-head">
            <div className="stage-head-left">
              <span className="stage-title">
                <MonitorPlay size={17} aria-hidden="true" />
                实时画面
              </span>
              {monitor.running ? (
                <span className="live-indicator">
                  <span className="live-dot" aria-hidden="true" />
                  实时
                </span>
              ) : (
                <span className="idle-indicator">未开始</span>
              )}
              <span className="stage-chip">
                <Video size={12} aria-hidden="true" />
                {monitor.sourceLabel}
              </span>
              <span className="stage-chip num">
                {monitor.frameSize.width} × {monitor.frameSize.height}
              </span>
              {editing ? <span className="stage-chip chip-edit">检测已暂停</span> : null}
            </div>
            <div className="stage-head-actions">
              <button
                type="button"
                data-testid="edit-zones"
                className={`btn btn-sm ${editing ? 'btn-primary' : 'btn-outline'}`}
                onClick={editing ? closeEditor : openEditor}
                disabled={!editing && !monitor.running}
                title={
                  editing
                    ? '退出区域编辑'
                    : monitor.running
                      ? '在当前画面上绘制区域'
                      : '启动视频源后可编辑区域'
                }
              >
                {editing ? <X size={14} aria-hidden="true" /> : <Crosshair size={14} aria-hidden="true" />}
                {editing ? '退出编辑' : '编辑区域'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={monitor.clearOverlay}
                disabled={monitor.persons.length === 0 || editing}
                title="清除当前画面上的检测框与标签（不删除事件）"
              >
                <Eraser size={14} aria-hidden="true" />
                清空画面
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost btn-icon"
                onClick={() => void toggleFullscreen()}
                disabled={editing}
                title={fullscreen ? '退出全屏' : '全屏显示实时画面'}
                aria-label={fullscreen ? '退出全屏' : '全屏显示实时画面'}
              >
                {fullscreen ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
              </button>
            </div>
          </header>

          <div className="stage" ref={stageViewportRef}>
            <div
              className={`stage-frame ${editing ? 'is-editing' : ''}`}
              style={stageStyle}
              onClick={editing ? handleStageClick : undefined}
              data-testid="stage-frame"
            >
              <video
                ref={monitor.videoRef}
                className={`stage-media ${showVideo ? '' : 'is-hidden'}`}
                playsInline
                muted
                aria-label="视频画面"
              />
              {monitor.sourceMode === 'rtsp' && showRtsp && monitor.rtspFrame ? (
                <img
                  className="stage-media"
                  src={monitor.rtspFrame.dataUrl}
                  alt="RTSP 实时画面"
                  draggable={false}
                />
              ) : null}
              <canvas
                ref={monitor.demoCanvasRef}
                width={1280}
                height={720}
                className={`stage-media stage-canvas ${showDemo ? '' : 'is-hidden'}`}
                aria-label="演示画面"
              />
              {editing && editSnapshot ? (
                <img
                  className="stage-media stage-snapshot"
                  src={editSnapshot}
                  alt="区域编辑底图（当前画面快照）"
                  draggable={false}
                />
              ) : null}

              {showOverlay ? (
                <LiveOverlay
                  frameSize={monitor.frameSize}
                  persons={editing ? [] : monitor.persons}
                  zones={camera.zones}
                  showSkeleton={config.general.showSkeleton}
                  editing={editing}
                  draftPoints={draftPoints}
                  editKind={editKind}
                  editName={editName}
                />
              ) : null}

              {!monitor.running && !editing ? (
                <div className="stage-empty">
                  {monitor.starting ? (
                    <div className="stage-starting">
                      <Spinner size={26} />
                      <span>正在连接视频源…</span>
                      <small>首次加载模型可能需要几秒，请稍候</small>
                    </div>
                  ) : (
                    <EmptyState
                      icon={MonitorPlay}
                      title="选择视频源开始监测"
                      description={
                        <>
                          当前源：<strong>{monitor.sourceLabel}</strong>。在控制台选择视频源后点击「开始监测」；
                          {isDemo ? '演示模式可启动合成画面，无需摄像头。' : '数据仅保存在本机，不录制连续视频。'}
                        </>
                      }
                      action={
                        <div className="stage-cta">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={handleEmptyCta}
                            disabled={monitor.starting || editing}
                            data-testid="empty-start"
                          >
                            <Play size={15} fill="currentColor" aria-hidden="true" />
                            {emptyCtaLabel}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={monitor.starting || editing}
                          >
                            <Film size={15} aria-hidden="true" />
                            选择本地视频
                          </button>
                        </div>
                      }
                    />
                  )}
                </div>
              ) : null}

              {showWaitingRtsp ? (
                <div className="stage-waiting" role="status">
                  <Spinner size={22} />
                  <span>等待 RTSP 视频帧…</span>
                </div>
              ) : null}
            </div>
          </div>

          {editing ? (
            <div className="zone-edit-bar" data-testid="zone-edit-bar">
              <div className="zone-edit-row">
                <span className="zone-edit-badge">
                  <Crosshair size={13} aria-hidden="true" />
                  区域编辑
                </span>
                <div className="segmented" role="group" aria-label="区域类型">
                  <button
                    type="button"
                    className={editKind === 'restricted' ? 'is-active' : ''}
                    aria-pressed={editKind === 'restricted'}
                    onClick={() => changeEditKind('restricted')}
                  >
                    <MapPin size={13} aria-hidden="true" />
                    禁区
                  </button>
                  <button
                    type="button"
                    className={editKind === 'undercar' ? 'is-active' : ''}
                    aria-pressed={editKind === 'undercar'}
                    onClick={() => changeEditKind('undercar')}
                  >
                    <Wrench size={13} aria-hidden="true" />
                    车下作业区
                  </button>
                </div>
                <label className="zone-name-field">
                  <span className="field-label">区域名称</span>
                  <input
                    className="input input-zone-name"
                    value={editName}
                    onChange={(event) => setEditName(event.target.value)}
                    placeholder="例如：配电柜前 / 举升机下方"
                    maxLength={24}
                    aria-label="区域名称"
                  />
                </label>
                <span className={`zone-points-count ${draftPoints.length >= 3 ? 'is-ready' : ''}`}>
                  <Layers size={13} aria-hidden="true" />
                  顶点 {draftPoints.length}
                  <span className="muted-inline">/ 至少 3 个</span>
                </span>
              </div>
              <div className="zone-edit-row zone-edit-row-actions">
                <span className="zone-edit-hint">
                  <MousePointer2 size={13} aria-hidden="true" />
                  {draftPoints.length < 3
                    ? '在画面上依次点击添加多边形顶点；至少 3 个顶点后可保存。'
                    : '顶点已足够，可继续添加或点击「保存区域」。保存后立即生效并写回摄像头配置。'}
                  <span className="zone-edit-hint-muted"> Esc 取消 · Backspace 撤销上一点</span>
                </span>
                <div className="zone-edit-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setDraftPoints((prev) => prev.slice(0, -1))}
                    disabled={draftPoints.length === 0 || savingZone}
                  >
                    <Undo2 size={14} aria-hidden="true" />
                    撤销
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => setDraftPoints([])}
                    disabled={draftPoints.length === 0 || savingZone}
                  >
                    <Eraser size={14} aria-hidden="true" />
                    清空顶点
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={closeEditor}
                    disabled={savingZone}
                  >
                    <X size={14} aria-hidden="true" />
                    取消
                  </button>
                  <button
                    type="button"
                    data-testid="save-zone"
                    className="btn btn-sm btn-primary"
                    onClick={() => void handleSaveZone()}
                    disabled={draftPoints.length < 3 || savingZone}
                    title={draftPoints.length < 3 ? '至少需要 3 个顶点' : '保存区域并写回当前摄像头配置'}
                  >
                    {savingZone ? <Spinner size={14} /> : <Save size={14} aria-hidden="true" />}
                    保存区域
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="stage-legend">
              <div className="legend-items">
                <span className="legend-item">
                  <CheckCircle2 size={13} className="tone-ok" aria-hidden="true" />
                  已佩戴
                </span>
                <span className="legend-item">
                  <TriangleAlert size={13} className="tone-warn" aria-hidden="true" />
                  未佩戴
                </span>
                <span className="legend-item">
                  <CircleHelp size={13} className="tone-unknown" aria-hidden="true" />
                  无法判定（不告警）
                </span>
                <span className="legend-item">
                  <Smartphone size={13} className="tone-low" aria-hidden="true" />
                  使用手机
                </span>
                <span className="legend-item">
                  <MapPin size={13} className="tone-danger" aria-hidden="true" />
                  禁区
                </span>
                <span className="legend-item">
                  <Wrench size={13} className="tone-cyan" aria-hidden="true" />
                  车下作业区
                </span>
              </div>
              <span className="legend-hint">
                无法判定不触发告警；事件需人工确认
              </span>
            </div>
          )}
        </section>

        <aside className="live-rail">
          <section className="card rail-card overview-card">
            <header className="card-head">
              <div className="card-head-title">
                <span className="card-icon amber">
                  <Clock3 size={15} aria-hidden="true" />
                </span>
                <h2 className="card-title">今日概览</h2>
              </div>
              <span className="card-head-note">仅统计本机当日事件</span>
            </header>
            <div className="rail-stats">
              <div className="rail-stat">
                <span className={`rail-stat-value ${todayEvents.length ? 'amber' : ''}`}>
                  {todayEvents.length}
                </span>
                <span className="rail-stat-label">今日事件</span>
              </div>
              <div className="rail-stat">
                <span className={`rail-stat-value ${todayOpen ? 'amber' : ''}`}>{todayOpen}</span>
                <span className="rail-stat-label">待处理</span>
              </div>
              <div className="rail-stat">
                <span className={`rail-stat-value ${todayHigh ? 'red' : ''}`}>{todayHigh}</span>
                <span className="rail-stat-label">高优先级</span>
              </div>
              <div className="rail-stat">
                <span className={`rail-stat-value ${todayConfirmed ? 'green' : ''}`}>
                  {todayConfirmed}
                </span>
                <span className="rail-stat-label">已确认</span>
              </div>
            </div>
            <div className="rail-type-strip">
              {RULE_KEYS.map((key) => {
                const Icon = RULE_ICON[key];
                return (
                  <span key={key} className="rail-type-item">
                    <Icon size={12} aria-hidden="true" />
                    {RULE_META[key].shortLabel}
                    <b>{typeCounts[key]}</b>
                  </span>
                );
              })}
            </div>
          </section>

          <section className="card rail-card zones-card">
            <header className="card-head">
              <div className="card-head-title">
                <span className="card-icon cyan">
                  <Layers size={15} aria-hidden="true" />
                </span>
                <h2 className="card-title">区域</h2>
                <span className="count-plain">{camera.zones.length}</span>
              </div>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                onClick={editing ? closeEditor : openEditor}
                disabled={!editing && !monitor.running}
                title={!editing && !monitor.running ? '启动视频源后可编辑区域' : undefined}
              >
                {editing ? <X size={12} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
                {editing ? '退出编辑' : '添加区域'}
              </button>
            </header>
            {camera.zones.length === 0 ? (
              <EmptyState
                compact
                icon={MapPin}
                title="尚未划定区域"
                description="启动画面后点击「编辑区域」，在画面上圈出禁区或车下作业区。"
              />
            ) : (
              <ul className="zone-list">
                {camera.zones.map((zone) => {
                  const Icon = zone.kind === 'undercar' ? Wrench : MapPin;
                  return (
                    <li key={zone.id} className={`zone-row zone-row-${zone.kind} ${zone.enabled ? '' : 'is-off'}`}>
                      <span className={`zone-kind-icon zone-kind-${zone.kind}`} aria-hidden="true">
                        <Icon size={15} />
                      </span>
                      <span className="zone-row-main">
                        <span className="zone-row-name" title={zone.name}>
                          {zone.name}
                        </span>
                        <span className="zone-row-meta">
                          <ZoneKindBadge kind={zone.kind} />
                          <span className={`zone-state ${zone.enabled ? 'on' : 'off'}`}>
                            {zone.enabled ? '已启用' : '已停用'}
                          </span>
                          <span className="zone-point-count">{zone.points.length} 点</span>
                        </span>
                      </span>
                      <button
                        type="button"
                        className="icon-btn danger"
                        onClick={() => setPendingDelete(zone)}
                        aria-label={`删除区域 ${zone.name}`}
                        title={`删除区域「${zone.name}」`}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="rail-note">
              禁区触发闯入告警；车下作业区会抑制「疑似跌倒」告警。区域随配置保存在当前摄像头。
            </p>
          </section>

          <section className="card rail-card recent-card">
            <header className="card-head">
              <div className="card-head-title">
                <span className="card-icon red">
                  <History size={15} aria-hidden="true" />
                </span>
                <h2 className="card-title">最近事件</h2>
              </div>
              <button type="button" className="link-btn" onClick={() => navigate('events')}>
                查看全部
              </button>
            </header>
            {eventsLoading && recentEvents.length === 0 ? (
              <div className="rail-loading">
                <Spinner size={16} />
                正在读取事件…
              </div>
            ) : eventsError && recentEvents.length === 0 ? (
              <div className="rail-error">
                <TriangleAlert size={15} aria-hidden="true" />
                <span>事件读取失败</span>
                <button type="button" className="btn btn-xs btn-outline" onClick={onRefreshEvents}>
                  重试
                </button>
              </div>
            ) : recentEvents.length === 0 ? (
              <EmptyState
                compact
                icon={History}
                title="暂无事件"
                description="启动监测后，触发规则的事件会在这里和事件中心出现。"
              />
            ) : (
              <ul className="rail-events">
                {recentEvents.map((event) => {
                  const RuleIcon = RULE_ICON[event.type] ?? BellRing;
                  return (
                    <li key={event.id}>
                      <button
                        type="button"
                        className="rail-event"
                        onClick={() => navigate('events')}
                        title={`${event.title} · ${formatShortDateTime(event.triggeredAt)}`}
                      >
                        {event.snapshotDataUrl ? (
                          <img
                            className="rail-event-thumb"
                            src={event.snapshotDataUrl}
                            alt=""
                            draggable={false}
                          />
                        ) : (
                          <span className={`rail-event-thumb placeholder sev-${event.severity}`}>
                            <ImageOff size={14} aria-hidden="true" />
                            <RuleIcon size={14} aria-hidden="true" />
                          </span>
                        )}
                        <span className="rail-event-main">
                          <span className="rail-event-title">{event.title}</span>
                          <span className="rail-event-meta">
                            {formatShortDateTime(event.triggeredAt)} · 人员 #{event.trackId}
                          </span>
                        </span>
                        <ReviewBadge status={event.reviewStatus} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {recentAlertEvent ? (
              <div className="rail-hint">
                <BellRing size={12} aria-hidden="true" />
                最新告警：{recentAlertEvent.title}
              </div>
            ) : null}
          </section>
        </aside>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="file-input"
        onChange={handleFilePicked}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除区域"
        description={
          <span>
            确定删除区域「<strong>{pendingDelete?.name}</strong>」吗？删除后，该区域将不再参与禁区闯入判定或车下作业区跌倒抑制，且无法恢复。
          </span>
        }
        confirmLabel="删除区域"
        busy={deletingZone}
        onConfirm={() => void handleDeleteZone()}
        onCancel={() => {
          if (!deletingZone) setPendingDelete(null);
        }}
      />
    </div>
  );
}
