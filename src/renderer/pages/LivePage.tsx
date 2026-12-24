import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ChangeEvent, MouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowRight,
  Camera,
  Check,
  Crosshair,
  Download,
  Eraser,
  Film,
  FlaskConical,
  Layers,
  Magnet,
  MapPin,
  Maximize2,
  Minimize2,
  MonitorPlay,
  MousePointer2,
  Plus,
  RadioTower,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Square,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  Video,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AppConfig,
  AutoRepairApi,
  CameraProfile,
  EventRecord,
  FrameHealthState,
  NormalizedPoint,
  RuleKey,
  Zone,
  ZoneKind,
  ZoneTemplate,
} from '../../shared/types';
import type { ToastKind } from '../appTypes';
import type { MonitorController, SourceMode } from '../hooks/useMonitor';
import { useAnnotationRecorder } from '../hooks/useAnnotationRecorder';
import { deriveLiveHints } from '../lib/overlayModel';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Modal } from '../components/Modal';
import { LiveOverlay } from '../components/LiveOverlay';
import { RollingStartButton } from '../components/RollingStartButton';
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
  api: AutoRepairApi;
  config: AppConfig;
  camera: CameraProfile;
  /** 事件库：用于派生最近 8 秒的车辆/火焰/烟雾/人数提示（与标注导出一致） */
  events: EventRecord[];
  monitor: MonitorController;
  editRequest: number;
  notify: (kind: ToastKind, message: string) => void;
  saveConfig: (next: AppConfig) => Promise<AppConfig>;
  saveZones: (zones: Zone[]) => Promise<AppConfig>;
  renameCamera: (name: string) => Promise<AppConfig>;
  onSwitchCamera: (id: string) => Promise<void>;
  onAddCamera: (name: string) => Promise<void>;
  onDeleteCamera: (id: string) => Promise<void>;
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
  { type: 'running', label: '奔跑', icon: RULE_ICON.running, severity: 'medium' },
  { type: 'sleeping', label: '睡岗', icon: RULE_ICON.sleeping, severity: 'medium' },
  { type: 'climbing', label: '攀爬', icon: RULE_ICON.climbing, severity: 'high' },
  { type: 'smoking', label: '吸烟', icon: RULE_ICON.smoking, severity: 'medium' },
  { type: 'goggles', label: '护目镜', icon: RULE_ICON.goggles, severity: 'medium' },
  { type: 'gloves', label: '手套', icon: RULE_ICON.gloves, severity: 'medium' },
  { type: 'mask', label: '口罩', icon: RULE_ICON.mask, severity: 'medium' },
  { type: 'occupancy', label: '人数超限', icon: RULE_ICON.occupancy, severity: 'high' },
  { type: 'vehicle', label: '车辆接近', icon: RULE_ICON.vehicle, severity: 'high' },
  { type: 'fire', label: '火焰', icon: RULE_ICON.fire, severity: 'high' },
  { type: 'smoke', label: '烟雾', icon: RULE_ICON.smoke, severity: 'high' },
];

const FRAME_HEALTH_LABEL: Record<FrameHealthState, string> = {
  ok: '正常',
  black: '画面黑屏',
  covered: '镜头遮挡',
  frozen: '画面冻结',
};

const TEMPLATE_FORMAT = 'autorepairguard-zone-templates';

function extractTemplates(input: unknown): ZoneTemplate[] {
  const raw = Array.isArray(input)
    ? input
    : input && typeof input === 'object' && Array.isArray((input as { templates?: unknown }).templates)
      ? (input as { templates: unknown[] }).templates
      : null;
  if (!raw) throw new Error('模板格式不正确');
  const out: ZoneTemplate[] = [];
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Partial<ZoneTemplate>;
    if (!Array.isArray(t.points)) continue;
    const points = t.points
      .filter(
        (p): p is NormalizedPoint =>
          !!p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)),
      )
      .map((p) => ({ x: clamp01(Number(p.x)), y: clamp01(Number(p.y)) }));
    if (points.length < 3) continue;
    out.push({
      id: genId('tpl'),
      name: typeof t.name === 'string' && t.name.trim() ? t.name.trim().slice(0, 60) : '区域模板',
      kind: t.kind === 'undercar' ? 'undercar' : 'restricted',
      points,
    });
  }
  return out;
}

export function LivePage({
  active,
  isDemo,
  api,
  config,
  camera,
  events,
  monitor,
  editRequest,
  notify,
  saveConfig,
  saveZones,
  renameCamera,
  onSwitchCamera,
  onAddCamera,
  onDeleteCamera,
  onDemoEvent,
  pendingAlert,
  pendingCount,
  onOpenEvent,
}: LivePageProps) {
  const [editing, setEditing] = useState(false);
  const [cameraManagerOpen, setCameraManagerOpen] = useState(false);
  const [newCameraName, setNewCameraName] = useState('');
  const [cameraBusy, setCameraBusy] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState('');
  const [pendingDeleteCamera, setPendingDeleteCamera] = useState<CameraProfile | null>(null);
  const [drawMode, setDrawMode] = useState<'polygon' | 'rect'>('polygon');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [dragRect, setDragRect] = useState<{ start: NormalizedPoint; current: NormalizedPoint } | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templateBusy, setTemplateBusy] = useState(false);
  const [templateError, setTemplateError] = useState('');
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
  const rtspImgRef = useRef<HTMLImageElement | null>(null);
  editingRef.current = editing;

  /* 场景提示按秒过期：事件中的车辆/火焰/烟雾/人数提示只在最近窗口内显示 */
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const liveHints = useMemo(() => deriveLiveHints(events, nowTick), [events, nowTick]);

  /**
   * 标注导出帧：原始画面 + 当前检测数据。与 LiveOverlay 使用同一份 monitor.persons、
   * monitor.sceneBoxes、区域与标签口径；解码/就绪失败时返回 null，录制会提示重试。
   */
  const getAnnotationFrame = useCallback(() => {
    const mode = monitor.sourceMode;
    let source: CanvasImageSource | null = null;
    if (mode === 'webcam' || mode === 'file') {
      const video = monitor.videoRef.current;
      if (video && video.readyState >= 2 && video.videoWidth > 0) source = video;
    } else if (mode === 'demo') {
      source = monitor.demoCanvasRef.current;
    } else if (mode === 'rtsp') {
      const img = rtspImgRef.current;
      if (img && img.complete && img.naturalWidth > 0) source = img;
    }
    return {
      source,
      data: {
        persons: editing ? [] : monitor.persons,
        zones: camera.zones,
        sceneBoxes: monitor.sceneBoxes,
        sceneHints: liveHints.sceneHints,
        showSkeleton: config.general.showSkeleton,
        personExtraFlags: liveHints.personExtraFlags,
        hud: { cameraName: camera.name, sourceLabel: monitor.sourceLabel, appName: '安修卫士' },
      },
    };
  }, [camera.name, camera.zones, config.general.showSkeleton, editing, liveHints, monitor]);

  const canRecord =
    monitor.running &&
    !monitor.starting &&
    !editing &&
    (monitor.sourceMode !== 'rtsp' || Boolean(monitor.rtspFrame));
  const recorder = useAnnotationRecorder({
    api,
    frameSize: monitor.frameSize,
    getFrame: getAnnotationFrame,
    videoRef: monitor.videoRef,
    sourceMode: monitor.sourceMode,
    running: monitor.running,
    active,
    canRecord,
    cameraName: camera.name,
    isDemo,
    notify,
  });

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
    if (recorder.busy) {
      notify('info', '标注视频录制/导出进行中，请先停止并完成导出，再编辑区域。');
      return;
    }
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
  }, [camera.zones, monitor, notify, recorder.busy]);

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
      if (templateOpen || cameraManagerOpen) return;
      if (event.isComposing || event.keyCode === 229) return;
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
  }, [editing, closeEditor, templateOpen, cameraManagerOpen]);

  /* 关闭“更多”浮层：点击外部或按 Esc */
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const details = moreRef.current;
      if (details?.open && !details.contains(event.target as Node)) {
        details.open = false;
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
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

  const snapPoint = (raw: NormalizedPoint): NormalizedPoint => {
    const step = 0.05;
    const x = snapEnabled ? Math.round(raw.x / step) * step : raw.x;
    const y = snapEnabled ? Math.round(raw.y / step) * step : raw.y;
    return {
      x: Math.round(clamp01(x) * 10000) / 10000,
      y: Math.round(clamp01(y) * 10000) / 10000,
    };
  };

  const pointFromEvent = (
    target: HTMLElement,
    clientX: number,
    clientY: number,
  ): NormalizedPoint | null => {
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return snapPoint({
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height),
    });
  };

  const handleStageClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!editing || drawMode !== 'polygon') return;
    if ((event.target as HTMLElement).closest('.draft-point')) return;
    const point = pointFromEvent(event.currentTarget, event.clientX, event.clientY);
    if (point) setDraftPoints((prev) => [...prev, point]);
  };

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!editing || drawMode !== 'rect') return;
    if ((event.target as HTMLElement).closest('.draft-point')) return;
    const point = pointFromEvent(event.currentTarget, event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 忽略捕获失败 */
    }
    setDragRect({ start: point, current: point });
  };

  const handleStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRect) return;
    const point = pointFromEvent(event.currentTarget, event.clientX, event.clientY);
    if (point) setDragRect((prev) => (prev ? { ...prev, current: point } : prev));
  };

  const handleStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRect) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* 忽略释放失败 */
    }
    const { start, current } = dragRect;
    setDragRect(null);
    if (Math.abs(current.x - start.x) < 0.01 || Math.abs(current.y - start.y) < 0.01) return;
    const minX = Math.min(start.x, current.x);
    const maxX = Math.max(start.x, current.x);
    const minY = Math.min(start.y, current.y);
    const maxY = Math.max(start.y, current.y);
    setDraftPoints([
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ]);
  };

  const handleMoveDraftPoint = (index: number, raw: NormalizedPoint) => {
    const point = snapPoint(raw);
    setDraftPoints((prev) => prev.map((item, i) => (i === index ? point : item)));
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

  const openTemplates = () => {
    setTemplateError('');
    setTemplateOpen(true);
  };

  const applyTemplate = (template: ZoneTemplate) => {
    setDraftPoints(template.points.map((point) => ({ ...point })));
    setEditKind(template.kind);
    setEditName(template.name);
    setDrawMode('polygon');
    setDragRect(null);
    setTemplateOpen(false);
  };

  const saveCurrentTemplate = async () => {
    if (draftPoints.length < 3) {
      setTemplateError('至少需要 3 个顶点');
      return;
    }
    const existing = config.zoneTemplates ?? [];
    if (existing.length >= 30) {
      setTemplateError('最多保存 30 个模板');
      return;
    }
    setTemplateBusy(true);
    setTemplateError('');
    try {
      const template: ZoneTemplate = {
        id: genId('tpl'),
        name: editName.trim() || `区域模板 ${existing.length + 1}`,
        kind: editKind,
        points: draftPoints.map((point) => ({ ...point })),
      };
      await saveConfig({ ...config, zoneTemplates: [...existing, template] });
      notify('success', '已保存为模板。');
    } catch (error) {
      setTemplateError(friendlyError(error, '保存模板失败'));
    } finally {
      setTemplateBusy(false);
    }
  };

  const deleteTemplate = async (id: string) => {
    const existing = config.zoneTemplates ?? [];
    setTemplateBusy(true);
    setTemplateError('');
    try {
      await saveConfig({ ...config, zoneTemplates: existing.filter((item) => item.id !== id) });
    } catch (error) {
      setTemplateError(friendlyError(error, '删除模板失败'));
    } finally {
      setTemplateBusy(false);
    }
  };

  const exportTemplates = async () => {
    const templates = config.zoneTemplates ?? [];
    if (!templates.length) {
      setTemplateError('暂无模板');
      return;
    }
    setTemplateBusy(true);
    setTemplateError('');
    try {
      const result = await api.saveJson(
        JSON.stringify({ format: TEMPLATE_FORMAT, version: 2, templates }),
        `安修卫士-区域模板-${Date.now()}.json`,
      );
      if (result.saved) notify('success', '模板已导出。');
      else if (!result.canceled) setTemplateError(result.error || '导出失败');
    } catch (error) {
      setTemplateError(friendlyError(error, '导出模板失败'));
    } finally {
      setTemplateBusy(false);
    }
  };

  const importTemplates = async () => {
    setTemplateBusy(true);
    setTemplateError('');
    try {
      const picked = await api.openJson();
      if (picked.canceled) return;
      if (!picked.opened || !picked.data) {
        setTemplateError(picked.error || '读取模板失败');
        return;
      }
      const imported = extractTemplates(JSON.parse(picked.data) as unknown);
      if (!imported.length) {
        setTemplateError('没有可导入的模板');
        return;
      }
      const existing = config.zoneTemplates ?? [];
      await saveConfig({ ...config, zoneTemplates: [...existing, ...imported].slice(0, 30) });
      notify('success', `已导入 ${imported.length} 个模板。`);
    } catch (error) {
      setTemplateError(friendlyError(error, '导入模板失败'));
    } finally {
      setTemplateBusy(false);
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

  const handleSwitchCamera = async (id: string) => {
    if (id === camera.id || cameraBusy) return;
    setCameraBusy(id);
    setCameraError('');
    try {
      await onSwitchCamera(id);
      setCameraManagerOpen(false);
    } catch (error) {
      notify('error', `切换工位失败：${friendlyError(error)}`);
      setCameraError(friendlyError(error));
    } finally {
      setCameraBusy(null);
    }
  };

  const handleAddCamera = async () => {
    const name = newCameraName.trim();
    if (!name) {
      setCameraError('填写工位名称');
      return;
    }
    if (cameraBusy) return;
    setCameraBusy('add');
    setCameraError('');
    try {
      await onAddCamera(name);
      setNewCameraName('');
    } catch (error) {
      setCameraError(friendlyError(error));
    } finally {
      setCameraBusy(null);
    }
  };

  const handleDeleteCamera = async () => {
    if (!pendingDeleteCamera || cameraBusy) return;
    const target = pendingDeleteCamera;
    setCameraBusy('delete');
    setCameraError('');
    try {
      await onDeleteCamera(target.id);
      setPendingDeleteCamera(null);
      if (cameraManagerOpen && config.cameras.length <= 1) setCameraManagerOpen(false);
    } catch (error) {
      notify('error', `删除工位失败：${friendlyError(error)}`);
      setCameraError(friendlyError(error));
    } finally {
      setCameraBusy(null);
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
  const controlsLocked = monitor.starting || editing || recorder.busy;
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
            disabled={!editing && (!monitor.running || monitor.starting || recorder.busy)}
            title={
              editing
                ? '退出区域编辑'
                : recorder.busy
                  ? '标注视频录制/导出进行中，完成后可编辑区域'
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
                <h2>工位</h2>
                <div className="camera-switch-row">
                  <select
                    className="input"
                    value={camera.id}
                    onChange={(event) => void handleSwitchCamera(event.target.value)}
                    aria-label="切换工位"
                    disabled={cameraBusy !== null || editing || monitor.starting}
                  >
                    {config.cameras.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline"
                    onClick={() => {
                      setCameraError('');
                      setNewCameraName('');
                      setCameraManagerOpen(true);
                    }}
                    title="管理工位"
                  >
                    <Plus size={14} aria-hidden="true" />
                    管理
                  </button>
                </div>
              </section>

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
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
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

          <RollingStartButton
            running={monitor.running}
            starting={monitor.starting}
            disabled={startDisabled}
            title={startTitle}
            onClick={() => {
              if (monitor.running) void monitor.stop();
              else void monitor.start();
            }}
          />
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
              ) : null}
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
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {(monitor.sourceError || monitor.detectError || (monitor.frameHealth && monitor.frameHealth.state !== 'ok')) && (
        <div className="live-notices">
          {monitor.frameHealth && monitor.frameHealth.state !== 'ok' ? (
            <InlineNotice tone="warning">
              <strong>画面异常：</strong>
              {FRAME_HEALTH_LABEL[monitor.frameHealth.state]}
              {monitor.frameHealth.since ? ` · ${formatClock(monitor.frameHealth.since)} 起` : ''}
            </InlineNotice>
          ) : null}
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
            className={`stage-frame ${editing ? 'is-editing' : ''} ${drawMode === 'rect' && editing ? 'is-drawing-rect' : ''}`.trim()}
            onClick={editing ? handleStageClick : undefined}
            onPointerDown={editing ? handleStagePointerDown : undefined}
            onPointerMove={editing ? handleStagePointerMove : undefined}
            onPointerUp={editing ? handleStagePointerUp : undefined}
            onPointerCancel={editing ? () => setDragRect(null) : undefined}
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
                ref={rtspImgRef}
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
                onMoveDraftPoint={editing ? handleMoveDraftPoint : undefined}
                sceneBoxes={monitor.sceneBoxes}
                sceneHints={liveHints.sceneHints}
                personExtraFlags={liveHints.personExtraFlags}
              />
            ) : null}

            {editing && dragRect ? (
              <div
                className={`rect-preview rect-preview-${editKind}`}
                style={{
                  left: `${Math.min(dragRect.start.x, dragRect.current.x) * 100}%`,
                  top: `${Math.min(dragRect.start.y, dragRect.current.y) * 100}%`,
                  width: `${Math.abs(dragRect.current.x - dragRect.start.x) * 100}%`,
                  height: `${Math.abs(dragRect.current.y - dragRect.start.y) * 100}%`,
                }}
                aria-hidden="true"
              />
            ) : null}

            {!monitor.running && !editing ? (
              <div className="stage-empty">
                {monitor.starting ? (
                  <div className="stage-starting">
                    <Spinner size={26} />
                    <span>正在连接视频源…</span>
                  </div>
                ) : (
                  <EmptyState icon={MonitorPlay} title="尚未开始监测" />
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
              <div className="segmented" role="group" aria-label="绘制方式">
                <button
                  type="button"
                  className={drawMode === 'polygon' ? 'is-active' : ''}
                  aria-pressed={drawMode === 'polygon'}
                  onClick={() => {
                    setDrawMode('polygon');
                    setDragRect(null);
                  }}
                >
                  <Crosshair size={13} aria-hidden="true" />
                  多边形
                </button>
                <button
                  type="button"
                  className={drawMode === 'rect' ? 'is-active' : ''}
                  aria-pressed={drawMode === 'rect'}
                  onClick={() => {
                    setDrawMode('rect');
                    setDragRect(null);
                  }}
                >
                  <Square size={13} aria-hidden="true" />
                  矩形
                </button>
              </div>
              <button
                type="button"
                className={`btn btn-sm ${snapEnabled ? 'btn-primary' : 'btn-ghost'} zone-snap-toggle`}
                aria-pressed={snapEnabled}
                onClick={() => setSnapEnabled((prev) => !prev)}
                title="网格吸附"
              >
                <Magnet size={14} aria-hidden="true" />
                吸附 {snapEnabled ? '开' : '关'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={openTemplates}
                title="区域模板"
              >
                <Layers size={14} aria-hidden="true" />
                模板
              </button>
              <span className="zone-edit-hint">
                <MousePointer2 size={13} aria-hidden="true" />
                {drawMode === 'polygon' ? '点击画面添加顶点' : '在画面拖动框选'}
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
                跌倒 / 禁区 / 车辆
              </span>
              <span>
                <i className="legend-swatch swatch-scene" aria-hidden="true" />
                火焰 / 烟雾
              </span>
            </div>

            <div className="live-record" data-testid="live-record" data-phase={recorder.phase}>
              {recorder.phase === 'recording' ? (
                <>
                  <span
                    className="live-record-status is-recording"
                    role="status"
                    aria-live="polite"
                    data-testid="record-status"
                  >
                    <span className="rec-dot" aria-hidden="true" />
                    标记录制中
                    <span className="live-record-clock num">{recorder.elapsedLabel}</span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="record-stop"
                    onClick={recorder.stopAndExport}
                    title="停止录制并导出为 MP4（不含麦克风/音频）"
                  >
                    <Square size={12} aria-hidden="true" />
                    停止并导出
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    data-testid="record-cancel"
                    onClick={recorder.cancel}
                    title="放弃本次录制，不保存文件"
                  >
                    <X size={14} aria-hidden="true" />
                    取消
                  </button>
                </>
              ) : recorder.phase === 'exporting' ? (
                <span
                  className="live-record-status is-exporting"
                  role="status"
                  aria-live="polite"
                  data-testid="record-status"
                >
                  <Spinner size={13} />
                  正在生成 MP4…
                  <span className="live-record-progress" aria-hidden="true" />
                </span>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm btn-outline live-record-start"
                  data-testid="export-annotated-video"
                  onClick={() => recorder.start()}
                  disabled={!canRecord || !recorder.supported}
                  title={
                    !recorder.supported
                      ? '当前环境不支持标注视频录制（需要 MediaRecorder 与 Canvas 捕获能力）'
                      : canRecord
                        ? '录制当前标注画面并导出为 MP4（不采集麦克风/音频）；本地视频播放结束时自动停止'
                        : '启动监控并等待画面就绪后可用'
                  }
                >
                  <Video size={14} aria-hidden="true" />
                  导出标注视频
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      <Modal
        open={templateOpen}
        title="区域模板"
        onClose={() => {
          if (!templateBusy) setTemplateOpen(false);
        }}
        busy={templateBusy}
        width={540}
        testId="zone-template-manager"
        footer={
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setTemplateOpen(false)}
            disabled={templateBusy}
          >
            关闭
          </button>
        }
      >
        <div className="zone-template-manager">
          <div className="zone-template-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => void saveCurrentTemplate()}
              disabled={draftPoints.length < 3 || templateBusy}
            >
              <Save size={14} aria-hidden="true" />
              保存当前为模板
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={() => void exportTemplates()}
              disabled={!(config.zoneTemplates ?? []).length || templateBusy}
            >
              <Download size={14} aria-hidden="true" />
              导出
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={() => void importTemplates()}
              disabled={templateBusy}
            >
              <Upload size={14} aria-hidden="true" />
              导入
            </button>
          </div>
          {(config.zoneTemplates ?? []).length === 0 ? (
            <div className="zone-template-empty">暂无模板</div>
          ) : (
            <ul className="zone-template-list">
              {(config.zoneTemplates ?? []).map((template) => (
                <li key={template.id} className="zone-template-row">
                  <span className={`zone-template-icon zone-kind-${template.kind}`} aria-hidden="true">
                    {template.kind === 'undercar' ? <Wrench size={15} /> : <MapPin size={15} />}
                  </span>
                  <span className="zone-template-copy">
                    <strong>{template.name}</strong>
                    <span>
                      {ZONE_KIND_LABEL[template.kind]} · {template.points.length} 个顶点
                    </span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-xs btn-outline"
                    onClick={() => applyTemplate(template)}
                    disabled={templateBusy}
                  >
                    应用
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => void deleteTemplate(template.id)}
                    disabled={templateBusy}
                    aria-label={`删除模板 ${template.name}`}
                    title="删除模板"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {templateError ? (
            <p className="ds-form-error" role="alert">
              {templateError}
            </p>
          ) : null}
        </div>
      </Modal>

      <Modal
        open={cameraManagerOpen}
        title="工位管理"
        onClose={() => {
          if (!cameraBusy) setCameraManagerOpen(false);
        }}
        busy={cameraBusy !== null}
        width={500}
        testId="camera-manager"
        footer={
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setCameraManagerOpen(false)}
            disabled={cameraBusy !== null}
          >
            关闭
          </button>
        }
      >
        <div className="camera-manager">
          <ul className="camera-manage-list">
            {config.cameras.map((item) => {
              const active = item.id === camera.id;
              const busy = cameraBusy === item.id;
              return (
                <li key={item.id} className={`camera-manage-row ${active ? 'is-active' : ''}`}>
                  <span className="camera-manage-main">
                    <strong>{item.name}</strong>
                    <span>{active ? '当前' : `${item.zones.length} 个区域`}</span>
                  </span>
                  {!active ? (
                    <button
                      type="button"
                      className="btn btn-xs btn-outline"
                      onClick={() => void handleSwitchCamera(item.id)}
                      disabled={cameraBusy !== null}
                    >
                      {busy ? <Spinner size={13} /> : null}
                      切换
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setPendingDeleteCamera(item)}
                    disabled={cameraBusy !== null || config.cameras.length <= 1}
                    aria-label={`删除工位 ${item.name}`}
                    title={config.cameras.length <= 1 ? '至少保留一个工位' : '删除工位'}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="camera-add-row">
            <input
              className="input"
              type="text"
              maxLength={40}
              value={newCameraName}
              onChange={(event) => {
                setNewCameraName(event.target.value);
                setCameraError('');
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void handleAddCamera();
                }
              }}
              placeholder="工位名称"
              aria-label="新工位名称"
              disabled={config.cameras.length >= 4 || cameraBusy !== null}
            />
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => void handleAddCamera()}
              disabled={!newCameraName.trim() || config.cameras.length >= 4 || cameraBusy !== null}
            >
              {cameraBusy === 'add' ? <Spinner size={13} /> : <Plus size={14} aria-hidden="true" />}
              添加工位
            </button>
          </div>
          {config.cameras.length >= 4 ? <p className="ds-form-hint">最多 4 个工位</p> : null}
          {cameraError ? (
            <p className="ds-form-error" role="alert">
              {cameraError}
            </p>
          ) : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={pendingDeleteCamera !== null}
        title="删除工位"
        description={
          pendingDeleteCamera ? (
            <>
              删除工位「<strong>{pendingDeleteCamera.name}</strong>」及其规则与区域？
            </>
          ) : null
        }
        confirmLabel="删除工位"
        busy={cameraBusy === 'delete'}
        onConfirm={() => void handleDeleteCamera()}
        onCancel={() => {
          if (cameraBusy !== 'delete') setPendingDeleteCamera(null);
        }}
      />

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
