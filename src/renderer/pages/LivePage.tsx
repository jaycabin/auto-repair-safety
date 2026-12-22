import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, ChangeEvent, MouseEvent } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowRight,
  Camera,
  Check,
  Crosshair,
  Eraser,
  Film,
  FlaskConical,
  Layers,
  LoaderCircle,
  MapPin,
  Maximize2,
  Minimize2,
  MonitorPlay,
  MousePointer2,
  Play,
  RadioTower,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Square,
  TriangleAlert,
  Undo2,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AppConfig,
  CameraProfile,
  EventRecord,
  NormalizedPoint,
  RuleKey,
  Zone,
  ZoneKind,
} from '../../shared/types';
import type { ToastKind } from '../appTypes';
import type { MonitorController, SourceMode } from '../hooks/useMonitor';
import { LiveOverlay } from '../components/LiveOverlay';
import {
  EmptyState,
  InlineNotice,
  RULE_ICON,
  Spinner,
} from '../components/ui';
import {
  ZONE_KIND_LABEL,
  clamp01,
  eventTitle,
  formatClock,
  friendlyError,
  genId,
  ruleMeta,
} from '../lib/format';

export interface LivePageProps {
  active: boolean;
  isDemo: boolean;
  config: AppConfig;
  camera: CameraProfile;
  monitor: MonitorController;
  editRequest: number;
  notify: (kind: ToastKind, message: string) => void;
  saveZones: (zones: Zone[]) => Promise<AppConfig>;
  renameCamera: (name: string) => Promise<AppConfig>;
  onDemoEvent: (type: RuleKey) => void;
  pendingAlert: EventRecord | null;
  pendingCount: number;
  onOpenEvent: (id: string) => void;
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
  { type: 'phone', label: '手机', icon: RULE_ICON.phone, severity: 'low' },
  { type: 'zone', label: '禁区', icon: MapPin, severity: 'high' },
];

export function LivePage({
  active,
  isDemo,
  config,
  camera,
  monitor,
  editRequest,
  notify,
  saveZones,
  renameCamera,
  onDemoEvent,
  pendingAlert,
  pendingCount,
  onOpenEvent,
}: LivePageProps) {
  const [editing, setEditing] = useState(false);
  const [editKind, setEditKind] = useState<ZoneKind>('restricted');
  const [editName, setEditName] = useState('');
  const [draftPoints, setDraftPoints] = useState<NormalizedPoint[]>([]);
  const [editSnapshot, setEditSnapshot] = useState<string | null>(null);
  const [savingZone, setSavingZone] = useState(false);
  const [nameInput, setNameInput] = useState(camera.name);
  const [savingName, setSavingName] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const consoleRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastEditRequestRef = useRef(0);
  const editingRef = useRef(false);
  const moreRef = useRef<HTMLDetailsElement | null>(null);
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
    if (moreRef.current) moreRef.current.open = false;
    if (!snapshot) {
      notify('info', '未能截取当前画面，将直接以实时画面作为区域编辑底图。');
    }
  }, [camera.zones, monitor, notify]);

  /* 离开实时画面时自动退出编辑，恢复检测 */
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
      setFullscreen(Boolean(consoleRef.current && document.fullscreenElement === consoleRef.current));
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await consoleRef.current?.requestFullscreen();
      }
    } catch {
      notify('info', '当前环境不支持全屏显示。');
    }
  }, [notify]);

  /* 编辑时快捷键 */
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

  /* 关闭“更多”浮层：点击外部或按 Esc */
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const details = moreRef.current;
      if (details?.open && !details.contains(event.target as Node)) {
        details.open = false;
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && moreRef.current?.open) {
        moreRef.current.open = false;
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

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

  /* 控制状态 */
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
  const sourceRowVisible = sourceMode !== 'demo';

  return (
    <div className="page live-page" data-testid="page-live">
      <header className="live-toolbar">
        <h1 className="live-title">实时画面</h1>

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
                <Icon size={14} aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="live-toolbar-actions">
          <button
            type="button"
            data-testid="edit-zones"
            className={`btn btn-sm ${editing ? 'btn-primary' : 'btn-ghost'}`}
            onClick={editing ? closeEditor : openEditor}
            disabled={!editing && (!monitor.running || monitor.starting)}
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

          <details className="live-more" ref={moreRef}>
            <summary
              className="btn btn-sm btn-ghost live-more-trigger"
              title="摄像头名称、演示工具与运行状态"
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              更多
            </summary>
            <div className="live-more-panel">
              <section className="more-section">
                <h2>摄像头名称</h2>
                <div className="camera-name-row">
                  <input
                    id="camera-name-input"
                    data-testid="camera-name-input"
                    className="input"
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
                    保存
                  </button>
                </div>
                <p className="more-note">名称会出现在告警与事件记录中。</p>
              </section>

              {isDemo ? (
                <section className="more-section">
                  <h2>演示告警</h2>
                  <div className="demo-triggers" role="group" aria-label="演示告警触发">
                    {DEMO_TRIGGERS.map((trigger) => {
                      const Icon = trigger.icon;
                      return (
                        <button
                          key={trigger.type}
                          type="button"
                          data-testid={`demo-trigger-${trigger.type}`}
                          className={`demo-trigger sev-${trigger.severity}`}
                          onClick={() => onDemoEvent(trigger.type)}
                          title={`立即生成一条「${ruleMeta(trigger.type).label}」模拟告警`}
                        >
                          <Icon size={13} aria-hidden="true" />
                          {trigger.label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="more-note">画面、检测框与告警均为模拟数据；点击可生成一条告警验证提醒流程。</p>
                </section>
              ) : null}

              <section className="more-section">
                <h2>运行状态</h2>
                <dl className="live-diagnostics">
                  <div>
                    <dt>模型</dt>
                    <dd>
                      {monitor.running
                        ? monitor.modelReady
                          ? '就绪'
                          : '加载中'
                        : monitor.starting
                          ? '加载中'
                          : '待机'}
                    </dd>
                  </div>
                  <div>
                    <dt>画面</dt>
                    <dd className="num">
                      {monitor.frameSize.width} × {monitor.frameSize.height}
                    </dd>
                  </div>
                  <div>
                    <dt>分析帧率</dt>
                    <dd className="num">
                      {monitor.running && monitor.fps > 0 ? `${monitor.fps.toFixed(1)} FPS` : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>检测延迟</dt>
                    <dd className="num">
                      {monitor.running && monitor.latencyMs != null ? `${monitor.latencyMs} ms` : '—'}
                    </dd>
                  </div>
                </dl>
                {monitor.running ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost more-clear"
                    onClick={monitor.clearOverlay}
                    disabled={monitor.persons.length === 0 || editing}
                    title="清除当前画面上的检测框与标签（不删除事件）"
                  >
                    <Eraser size={14} aria-hidden="true" />
                    清空当前检测框
                  </button>
                ) : null}
              </section>
            </div>
          </details>

          <button
            type="button"
            className="icon-btn live-fullscreen"
            onClick={() => void toggleFullscreen()}
            disabled={editing}
            title={fullscreen ? '退出全屏' : '全屏显示实时画面'}
            aria-label={fullscreen ? '退出全屏' : '全屏显示实时画面'}
          >
            {fullscreen ? (
              <Minimize2 size={16} aria-hidden="true" />
            ) : (
              <Maximize2 size={16} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            data-testid="start-monitor"
            className={`btn start-button ${monitor.running ? 'btn-outline' : 'btn-accent'}`}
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
              <Square size={13} fill="currentColor" aria-hidden="true" />
            ) : (
              <Play size={15} fill="currentColor" aria-hidden="true" />
            )}
            {monitor.starting ? '启动中…' : monitor.running ? '停止监测' : '开始监测'}
          </button>
        </div>
      </header>

      {sourceRowVisible ? (
        <div className="live-source-row">
          {sourceMode === 'webcam' ? (
            <>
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
              {monitor.running ? <span className="source-note">切换设备会自动重连</span> : null}
            </>
          ) : null}

          {sourceMode === 'file' ? (
            <>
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
                <span className="source-note">支持 MP4 / WebM 等格式；文件仅在本机读取。</span>
              )}
            </>
          ) : null}

          {sourceMode === 'rtsp' ? (
            <>
              <div className="input-with-icon rtsp-input">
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
                <span className="source-note">本机 FFmpeg 解码</span>
              )}
            </>
          ) : null}
        </div>
      ) : null}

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

      <section className="live-stage" style={stageStyle} aria-label="实时画面">
        <div className="live-console" ref={consoleRef}>
          {pendingAlert && !editing ? (
            <button
              type="button"
              className={`stage-alert sev-${pendingAlert.severity}`}
              data-testid="live-alert"
              onClick={() => onOpenEvent(pendingAlert.id)}
              title="前往事件中心处理当前告警"
            >
              <span className="stage-alert-dot" aria-hidden="true" />
              <span className="stage-alert-title">{eventTitle(pendingAlert).replace(/^\[演示\]\s*/, '')}</span>
              <span className="stage-alert-meta">
                {pendingAlert.cameraName || pendingAlert.cameraId} · {formatClock(pendingAlert.triggeredAt)}
                {pendingCount > 1 ? ` · 另有 ${pendingCount - 1} 条` : ''}
              </span>
              <span className="stage-alert-action">
                去处理
                <ArrowRight size={13} aria-hidden="true" />
              </span>
            </button>
          ) : null}

          <div
            className={`stage-frame ${editing ? 'is-editing' : ''}`}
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
                        当前为<strong>{monitor.sourceLabel}</strong>。点击上方「开始监测」后，检测框与区域会叠加在画面上。
                        <span className="empty-subline">
                          {isDemo
                            ? '演示模式使用合成画面与模拟检测。'
                            : '数据只保存在本机，不录制连续视频。'}
                        </span>
                      </>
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

            {monitor.running && !editing ? (
              <div className="stage-hud" aria-hidden="true">
                <span className="live-dot" />
                <span>{camera.name}</span>
                <span className="hud-sep">·</span>
                <span>{monitor.sourceLabel}</span>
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
                  className="input"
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
              <span className="zone-edit-paused">检测已暂停</span>
            </div>
            <div className="zone-edit-row zone-edit-row-actions">
              <span className="zone-edit-hint">
                <MousePointer2 size={13} aria-hidden="true" />
                {draftPoints.length < 3
                  ? '在画面上依次点击添加多边形顶点；至少 3 个顶点后可保存。'
                  : '顶点已足够，可继续添加或点击「保存区域」。保存后立即生效。'}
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
          <div className="stage-foot">
            <div className="stage-legend" aria-label="检测状态颜色图例">
              <span>
                <i className="legend-swatch swatch-ok" aria-hidden="true" />
                正常
              </span>
              <span>
                <i className="legend-swatch swatch-warn" aria-hidden="true" />
                未佩戴
              </span>
              <span>
                <i className="legend-swatch swatch-unknown" aria-hidden="true" />
                无法判定
              </span>
              <span>
                <i className="legend-swatch swatch-low" aria-hidden="true" />
                手机
              </span>
              <span>
                <i className="legend-swatch swatch-danger" aria-hidden="true" />
                跌倒 / 禁区
              </span>
            </div>
            <span className="stage-hint">无法判定不告警 · 疑似跌倒需人工确认</span>
          </div>
        )}
      </section>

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
    </div>
  );
}
