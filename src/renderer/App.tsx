import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import { APP_NAME, RULE_META, makeDefaultCamera, normalizeConfig } from '../shared/defaults';
import type {
  AppConfig,
  AppInfo,
  AutoRepairApi,
  EventRecord,
  GeneralSettings,
  ReviewStatus,
  RuleKey,
  SecurityState,
  SourceConfig,
  Zone,
} from '../shared/types';
import { getApi } from './api';
import { PAGE_KEYS, PAGE_META, type PageKey, type ToastItem, type ToastKind } from './appTypes';
import { Topbar } from './components/AppChrome';
import { ManagementLock, UnlockDialog } from './components/Security';
import { sortBySeverity } from './components/ui';
import { Toasts } from './components/Toasts';
import { useMonitor } from './hooks/useMonitor';
import { playAlertTone, speakAlert, stopSpeech } from './lib/audio';
import { SEVERITY_RANK, friendlyError } from './lib/format';
import { inQuietHours, shouldSpeak, speechOptions } from './lib/reminders';
import { EventsPage } from './pages/EventsPage';
import { LivePage } from './pages/LivePage';
import { OverviewPage } from './pages/OverviewPage';
import { ReportsPage } from './pages/ReportsPage';
import { RulesPage } from './pages/RulesPage';
import { SettingsPage } from './pages/SettingsPage';

function readPageFromHash(): PageKey {
  if (typeof window === 'undefined') return 'overview';
  const raw = window.location.hash.replace(/^#\/?/, '');
  return (PAGE_KEYS as string[]).includes(raw) ? (raw as PageKey) : 'overview';
}

function BootScreen({
  bootError,
  booting,
  onRetry,
}: {
  bootError: string | null;
  booting: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="boot-screen">
      <div className="boot-panel">
        <div className="boot-brand">
          <span className="brand-mark brand-mark--lg" aria-hidden="true">
            安
          </span>
          <div>
            <div className="boot-name">{APP_NAME}</div>
          </div>
        </div>

        {bootError ? (
          <div className="boot-message">
            <div className="boot-error" role="alert">
              <TriangleAlert size={18} aria-hidden="true" />
              <div>
                <strong>无法读取本地配置</strong>
                <p>{bootError}</p>
              </div>
            </div>
            <div className="boot-actions">
              <button type="button" className="btn btn-primary" onClick={onRetry} disabled={booting}>
                {booting ? (
                  <LoaderCircle size={15} className="spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={15} aria-hidden="true" />
                )}
                重试
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => window.location.reload()}
              >
                重新加载页面
              </button>
            </div>
          </div>
        ) : (
          <div className="boot-loading" role="status">
            <LoaderCircle size={18} className="spin" aria-hidden="true" />
            <span>正在加载本地配置与模型信息…</span>
          </div>
        )}
      </div>
    </div>
  );
}

export default function App() {
  const handle = useMemo(() => getApi(), []);
  const { api, isDemo, mock } = handle;

  const [page, setPage] = useState<PageKey>(() => readPageFromHash());
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [events, setEvents] = useState<EventRecord[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [editRequest, setEditRequest] = useState(0);
  const [eventFocus, setEventFocus] = useState<{ id: string; seq: number } | null>(null);
  const [security, setSecurity] = useState<SecurityState>({ pinSet: false, unlocked: true, actor: '' });
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [muted, setMuted] = useState(false);

  const configRef = useRef<AppConfig | null>(null);
  configRef.current = config;
  const toastSeqRef = useRef(0);
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const eventsLoadedRef = useRef(false);
  const securityRef = useRef<SecurityState>(security);
  securityRef.current = security;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const pendingUnlocksRef = useRef<Array<(ok: boolean) => void>>([]);
  const lastAlertAtRef = useRef(0);

  /* ---------------- 页面导航 ---------------- */
  useEffect(() => {
    const onHash = () => setPage(readPageFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = useCallback((next: PageKey) => {
    setPage(next);
    if (window.location.hash !== `#${next}`) {
      try {
        window.history.replaceState(null, '', `#${next}`);
      } catch {
        window.location.hash = next;
      }
    }
  }, []);

  useEffect(() => {
    document.title = `${PAGE_META[page].title} · ${APP_NAME}`;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [page]);

  /* ---------------- Toast ---------------- */
  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback((kind: ToastKind, message: string) => {
    const id = ++toastSeqRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(
      () => {
        setToasts((prev) => prev.filter((toast) => toast.id !== id));
      },
      kind === 'error' ? 6500 : 4200,
    );
  }, []);

  /* ---------------- 启动：配置与应用信息 ---------------- */
  const loadConfig = useCallback(async () => {
    setBooting(true);
    setBootError(null);
    try {
      const loaded = await api.getConfig();
      const normalized = normalizeConfig(loaded);
      configRef.current = normalized;
      setConfig(normalized);
    } catch (error) {
      setBootError(friendlyError(error, '读取本地配置失败，请重试'));
    } finally {
      setBooting(false);
    }
  }, [api]);

  const loadInfo = useCallback(async () => {
    setInfoError(null);
    try {
      const info = await api.getAppInfo();
      setAppInfo(info);
    } catch (error) {
      setInfoError(friendlyError(error, '读取应用信息失败'));
    }
  }, [api]);

  useEffect(() => {
    void loadConfig();
    void loadInfo();
  }, [loadConfig, loadInfo]);

  /* ---------------- 管理锁定 ---------------- */
  const loadSecurity = useCallback(async () => {
    try {
      const state = await api.getSecurityState();
      securityRef.current = state;
      setSecurity(state);
    } catch {
      /* 主进程不可用时保持默认状态；写入仍由主进程校验 */
    }
  }, [api]);

  useEffect(() => {
    void loadSecurity();
  }, [loadSecurity]);

  const applySecurity = useCallback((state: SecurityState) => {
    securityRef.current = state;
    setSecurity(state);
  }, []);

  const ensureUnlocked = useCallback((): Promise<boolean> => {
    const current = securityRef.current;
    if (!current.pinSet || current.unlocked) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      pendingUnlocksRef.current.push(resolve);
      setUnlockOpen(true);
    });
  }, []);

  const resolveUnlock = useCallback((state: SecurityState | null) => {
    setUnlockOpen(false);
    const waiters = pendingUnlocksRef.current;
    pendingUnlocksRef.current = [];
    if (state) {
      securityRef.current = state;
      setSecurity(state);
      for (const resolve of waiters) resolve(true);
    } else {
      for (const resolve of waiters) resolve(false);
    }
  }, []);

  const toggleLock = useCallback(async () => {
    const current = securityRef.current;
    if (!current.pinSet) return;
    if (!current.unlocked) {
      void ensureUnlocked();
      return;
    }
    try {
      const state = await api.lockSecurity();
      applySecurity(state);
      notify('info', '管理已锁定。');
    } catch (error) {
      notify('error', `锁定失败：${friendlyError(error)}`);
    }
  }, [api, applySecurity, ensureUnlocked, notify]);

  useEffect(() => {
    api.onMuteShortcut?.(() => setMuted((previous) => !previous));
  }, [api]);

  /* ---------------- 事件列表 ---------------- */
  const loadEvents = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!options?.silent) setEventsLoading(true);
      try {
        const list = await api.listEvents();
        const safeList = Array.isArray(list) ? list : [];
        setEvents(safeList);
        setEventsError(null);
        eventsLoadedRef.current = true;
        for (const event of safeList) {
          if (event?.id) seenEventIdsRef.current.add(event.id);
        }
      } catch (error) {
        setEventsError(friendlyError(error, '读取事件失败'));
      } finally {
        setEventsLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  useEffect(() => {
    api.onEventsChanged?.(() => {
      void loadEvents({ silent: true });
    });
  }, [api, loadEvents]);

  const reloadAll = useCallback(async () => {
    try {
      const loaded = await api.getConfig();
      const normalized = normalizeConfig(loaded);
      configRef.current = normalized;
      setConfig(normalized);
      await loadEvents();
      await loadSecurity();
    } catch (error) {
      notify('error', `重新读取数据失败：${friendlyError(error)}`);
    }
  }, [api, loadEvents, loadSecurity, notify]);

  const refreshEventsSilent = useCallback(() => {
    void loadEvents({ silent: true });
  }, [loadEvents]);

  const refreshEvents = useCallback(async () => {
    await loadEvents();
  }, [loadEvents]);

  /* ---------------- 新事件告警：声音 + 语音 ---------------- */
  const announceTopEvent = useCallback((event: EventRecord) => {
    lastAlertAtRef.current = Date.now();
    const general = configRef.current?.general;
    if (!general || mutedRef.current || inQuietHours(general.quietHours)) return;
    if (general.audioEnabled !== false) playAlertTone(event.severity, true, general.audioVolume);
    if (shouldSpeak(general, event.severity)) {
      const meta = RULE_META[event.type];
      speakAlert(meta?.speech ?? event.message ?? '请立即查看现场', true, speechOptions(general));
    }
  }, []);

  const handleNewEvents = useCallback((incoming: EventRecord[]) => {
    const fresh = incoming.filter((event) => event && event.id && !seenEventIdsRef.current.has(event.id));
    if (fresh.length === 0) return;
    for (const event of fresh) seenEventIdsRef.current.add(event.id);
    const sortedNew = [...fresh].sort(
      (a, b) =>
        (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
        b.triggeredAt - a.triggeredAt,
    );
    const top = sortedNew[0];
    announceTopEvent(top);
  }, [announceTopEvent]);

  /* ---------------- 配置与事件写操作 ---------------- */
  const persistConfig = useCallback(
    async (next: AppConfig): Promise<AppConfig> => {
      if (!(await ensureUnlocked())) throw new Error('已取消解锁');
      const saved = await api.saveConfig(next);
      const normalized = normalizeConfig(saved);
      configRef.current = normalized;
      setConfig(normalized);
      // 值班设置可能改变托盘/快捷键/自启状态，刷新能力信息供设置页显示。
      void loadInfo();
      return normalized;
    },
    [api, ensureUnlocked, loadInfo],
  );

  const saveZones = useCallback(
    async (zones: Zone[]): Promise<AppConfig> => {
      const current = configRef.current;
      if (!current) throw new Error('配置尚未加载，请稍后重试');
      const cam = current.cameras.find((item) => item.id === current.activeCameraId) ?? current.cameras[0];
      if (!cam) throw new Error('未找到当前摄像头配置');
      return persistConfig({
        ...current,
        cameras: current.cameras.map((item) => (item.id === cam.id ? { ...item, zones } : item)),
      });
    },
    [persistConfig],
  );

  const renameCamera = useCallback(
    async (name: string): Promise<AppConfig> => {
      const current = configRef.current;
      if (!current) throw new Error('配置尚未加载，请稍后重试');
      const trimmed = name.trim();
      if (!trimmed) throw new Error('摄像头名称不能为空');
      const cam = current.cameras.find((item) => item.id === current.activeCameraId) ?? current.cameras[0];
      if (!cam) throw new Error('未找到当前摄像头配置');
      return persistConfig({
        ...current,
        cameras: current.cameras.map((item) => (item.id === cam.id ? { ...item, name: trimmed } : item)),
      });
    },
    [persistConfig],
  );

  const updateGeneral = useCallback(
    async (patch: Partial<GeneralSettings>): Promise<AppConfig> => {
      const current = configRef.current;
      if (!current) throw new Error('配置尚未加载，请稍后重试');
      return persistConfig({ ...current, general: { ...current.general, ...patch } });
    },
    [persistConfig],
  );

  const handleSourcePersist = useCallback(
    (source: SourceConfig) => {
      const current = configRef.current;
      if (!current) return;
      const cameras = current.cameras.map((item) =>
        item.id === current.activeCameraId ? { ...item, source } : item,
      );
      void persistConfig({ ...current, activeSource: source, cameras }).catch(() => undefined);
    },
    [persistConfig],
  );

  const updateEventReview = useCallback(
    async (id: string, status: ReviewStatus, note?: string): Promise<EventRecord | null> => {
      if (!(await ensureUnlocked())) throw new Error('已取消解锁');
      const updated = await api.updateEventReview(id, status, note);
      if (!updated) throw new Error('事件不存在或已被清空，请刷新事件列表');
      setEvents((prev) =>
        prev.map((event) =>
          event.id === id
            ? { ...event, ...updated, snapshotDataUrl: updated.snapshotDataUrl ?? event.snapshotDataUrl }
            : event,
        ),
      );
      return updated;
    },
    [api, ensureUnlocked],
  );

  const clearAllEvents = useCallback(async () => {
    if (!(await ensureUnlocked())) throw new Error('已取消解锁');
    await api.clearEvents();
    setEvents([]);
    setEventsError(null);
    stopSpeech();
  }, [api, ensureUnlocked]);

  /* ---------------- 实时监控 ---------------- */
  const camera = useMemo(() => {
    if (!config) return null;
    return config.cameras.find((item) => item.id === config.activeCameraId) ?? config.cameras[0] ?? null;
  }, [config]);

  const monitor = useMonitor({
    api,
    isDemo,
    config,
    camera,
    onNewEvents: handleNewEvents,
    onEventsRefresh: refreshEventsSilent,
    onSourcePersist: handleSourcePersist,
  });
  const monitorRef = useRef(monitor);
  monitorRef.current = monitor;
  const rotateBusyRef = useRef(false);
  const pendingRotateStartRef = useRef(false);

  /* ---------------- 多工位：切换 / 添加 / 删除 / 轮巡 ---------------- */
  const switchCamera = useCallback(
    async (id: string) => {
      const current = configRef.current;
      if (!current) return;
      const target = current.cameras.find((item) => item.id === id);
      if (!target || id === current.activeCameraId) return;
      if (!(await ensureUnlocked())) return;
      const live = monitorRef.current;
      if (!isDemo && (live.running || live.starting)) await live.stop();
      await persistConfig({
        ...current,
        activeCameraId: id,
        activeSource: target.source ?? null,
      });
      notify('info', `已切换到「${target.name}」。`);
    },
    [ensureUnlocked, isDemo, notify, persistConfig],
  );

  const addCamera = useCallback(
    async (name: string) => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('填写工位名称');
      if (!(await ensureUnlocked())) throw new Error('已取消解锁');
      const current = configRef.current;
      if (!current) throw new Error('配置尚未加载');
      if (current.cameras.length >= 4) throw new Error('最多 4 个工位');
      const id = `cam-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const nextCamera = makeDefaultCamera(trimmed.slice(0, 40), id);
      const live = monitorRef.current;
      if (!isDemo && (live.running || live.starting)) await live.stop();
      await persistConfig({
        ...current,
        cameras: [...current.cameras, nextCamera],
        activeCameraId: id,
        activeSource: null,
      });
      notify('success', `工位「${trimmed}」已添加。`);
    },
    [ensureUnlocked, isDemo, notify, persistConfig],
  );

  const deleteCamera = useCallback(
    async (id: string) => {
      if (!(await ensureUnlocked())) throw new Error('已取消解锁');
      const current = configRef.current;
      if (!current) throw new Error('配置尚未加载');
      if (current.cameras.length <= 1) throw new Error('至少保留一个工位');
      const target = current.cameras.find((item) => item.id === id);
      if (!target) return;
      const remaining = current.cameras.filter((item) => item.id !== id);
      const removingActive = current.activeCameraId === id;
      const nextActive = removingActive ? remaining[0] : null;
      const live = monitorRef.current;
      if (!isDemo && removingActive && (live.running || live.starting)) await live.stop();
      await persistConfig({
        ...current,
        cameras: remaining,
        activeCameraId: nextActive ? nextActive.id : current.activeCameraId,
        activeSource: nextActive ? nextActive.source ?? null : current.activeSource ?? null,
      });
      notify('success', `工位「${target.name}」已删除。`);
    },
    [ensureUnlocked, isDemo, notify, persistConfig],
  );

  const rotateToCamera = useCallback(
    async (id: string) => {
      const current = configRef.current;
      if (!current || rotateBusyRef.current) return;
      const target = current.cameras.find((item) => item.id === id);
      if (!target || id === current.activeCameraId) return;
      rotateBusyRef.current = true;
      try {
        if (isDemo) {
          await persistConfig({
            ...current,
            activeCameraId: id,
            activeSource: target.source ?? current.activeSource ?? null,
          });
        } else {
          const live = monitorRef.current;
          if (live.running || live.starting) await live.stop();
          await persistConfig({
            ...current,
            activeCameraId: id,
            activeSource: target.source ?? null,
          });
          pendingRotateStartRef.current = true;
        }
      } catch (error) {
        console.warn('[rotate] 轮巡失败:', error);
      } finally {
        rotateBusyRef.current = false;
      }
    },
    [isDemo, persistConfig],
  );

  useEffect(() => {
    if (!pendingRotateStartRef.current) return undefined;
    pendingRotateStartRef.current = false;
    const timer = window.setTimeout(() => {
      const live = monitorRef.current;
      if (!live.running && !live.starting) void live.start().catch(() => undefined);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [config?.activeCameraId]);

  useEffect(() => {
    if (!config?.duty.rotateCameras) return undefined;
    if (!monitor.running || monitor.starting) return undefined;
    const seconds = Math.max(10, config.duty.rotateSec || 30);
    const timer = window.setInterval(() => {
      const current = configRef.current;
      if (!current?.duty.rotateCameras) return;
      if (securityRef.current.pinSet && !securityRef.current.unlocked) return;
      if (rotateBusyRef.current || monitorRef.current.starting) return;
      const eligible = isDemo
        ? current.cameras
        : current.cameras.filter(
            (item) => item.source?.type === 'rtsp' || item.source?.type === 'webcam',
          );
      if (eligible.length < 2) return;
      const index = eligible.findIndex((item) => item.id === current.activeCameraId);
      const next = eligible[(index + 1 + eligible.length) % eligible.length];
      if (next && next.id !== current.activeCameraId) void rotateToCamera(next.id);
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [
    config?.duty.rotateCameras,
    config?.duty.rotateSec,
    config?.activeCameraId,
    monitor.running,
    monitor.starting,
    isDemo,
    rotateToCamera,
  ]);

  const handleDemoEvent = useCallback(
    (type: RuleKey) => {
      if (!isDemo || !mock) {
        notify('info', '演示告警仅在浏览器演示模式（无 Electron API）下可用。');
        return;
      }
      try {
        const event = mock.triggerDemoEvent(type);
        if (!event) {
          notify('error', '生成演示告警失败，请重试。');
          return;
        }
        handleNewEvents([event]);
        void loadEvents({ silent: true });
      } catch (error) {
        notify('error', `生成演示告警失败：${friendlyError(error)}`);
      }
    },
    [handleNewEvents, isDemo, loadEvents, mock, notify],
  );

  const handleEditZones = useCallback(() => {
    void (async () => {
      if (!(await ensureUnlocked())) return;
      navigate('live');
      setEditRequest((count) => count + 1);
    })();
  }, [ensureUnlocked, navigate]);

  /* 事件页面的直接写操作（批量复核/撤销、加入误报样本）同样需要解锁管理。 */
  const eventsApi = useMemo<AutoRepairApi>(
    () => ({
      ...api,
      updateEventReviews: async (changes) => {
        if (!(await ensureUnlocked())) throw new Error('已取消解锁');
        return api.updateEventReviews(changes);
      },
      addMisreportSample: async (eventId, note) => {
        if (!(await ensureUnlocked())) throw new Error('已取消解锁');
        return api.addMisreportSample(eventId, note);
      },
    }),
    [api, ensureUnlocked],
  );

  const openEvents = useMemo(
    () => sortBySeverity(events.filter((event) => event.reviewStatus === 'open')),
    [events],
  );
  const currentAlert = openEvents[0] ?? null;
  const pendingCount = openEvents.length;
  const locked = security.pinSet && !security.unlocked;

  /* 未处理告警重复提醒：仅在有待处理事件、开启间隔且未静音/免打扰时触发。 */
  useEffect(() => {
    const repeatMin = config?.general.repeatUnhandledMin ?? 0;
    if (repeatMin <= 0 || !currentAlert) return undefined;
    const repeatMs = Math.max(1, repeatMin) * 60_000;
    const timer = window.setInterval(() => {
      if (!currentAlert) return;
      if (Date.now() - lastAlertAtRef.current >= repeatMs) {
        announceTopEvent(currentAlert);
      }
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [config?.general.repeatUnhandledMin, currentAlert?.id, announceTopEvent]);

  const openEventById = useCallback(
    (id: string) => {
      setEventFocus((prev) => ({ id, seq: (prev?.seq ?? 0) + 1 }));
      navigate('events');
    },
    [navigate],
  );

  /* ---------------- 启动与错误页面 ---------------- */
  if (!config || !camera) {
    if (bootError) {
      return (
        <BootScreen
          bootError={bootError}
          booting={booting}
          onRetry={() => void loadConfig()}
        />
      );
    }
    return <BootScreen bootError={null} booting={booting} onRetry={() => void loadConfig()} />;
  }

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          const target = document.getElementById('main-content');
          target?.focus();
          target?.scrollIntoView({ block: 'start' });
        }}
      >
        跳到主要内容
      </a>
      <Topbar
        page={page}
        onNavigate={navigate}
        pendingCount={pendingCount}
        isDemo={isDemo}
        running={monitor.running}
        starting={monitor.starting}
        security={security}
        muted={muted}
        onToggleMute={() => setMuted((previous) => !previous)}
        onToggleLock={() => void toggleLock()}
      />
      <main className="app-main" id="main-content" tabIndex={-1}>
        <div className="page-stack">
          <div className="page-host" hidden={page !== 'overview'}>
            <OverviewPage
              events={events}
              loading={eventsLoading}
              error={eventsError}
              onRefresh={() => void refreshEvents()}
              monitor={monitor}
              navigate={navigate}
              onOpenEvent={openEventById}
            />
          </div>
          <div className="page-host" hidden={page !== 'live'}>
            <LivePage
              active={page === 'live'}
              isDemo={isDemo}
              api={api}
              config={config}
              camera={camera}
              events={events}
              monitor={monitor}
              editRequest={editRequest}
              notify={notify}
              saveConfig={persistConfig}
              saveZones={saveZones}
              renameCamera={renameCamera}
              onSwitchCamera={switchCamera}
              onAddCamera={addCamera}
              onDeleteCamera={deleteCamera}
              onDemoEvent={handleDemoEvent}
              pendingAlert={currentAlert}
              pendingCount={pendingCount}
              onOpenEvent={openEventById}
            />
          </div>
          <div className="page-host" hidden={page !== 'events'}>
            <EventsPage
              api={eventsApi}
              active={page === 'events'}
              isDemo={isDemo}
              events={events}
              loading={eventsLoading}
              error={eventsError}
              onRefresh={refreshEvents}
              onEventsRefresh={refreshEventsSilent}
              onReview={updateEventReview}
              onClear={clearAllEvents}
              notify={notify}
              navigate={navigate}
              focusEvent={eventFocus}
            />
          </div>
          <div className="page-host" hidden={page !== 'reports'}>
            <ReportsPage
              events={events}
              loading={eventsLoading}
              error={eventsError}
              api={api}
              notify={notify}
              onRefresh={refreshEvents}
              isDemo={isDemo}
              navigate={navigate}
            />
          </div>
          <div className="page-host" hidden={page !== 'rules'}>
            {locked ? (
              <ManagementLock actor={security.actor} onUnlock={() => void ensureUnlocked()} />
            ) : (
              <RulesPage
                config={config}
                camera={camera}
                liveReady={monitor.running}
                notify={notify}
                saveConfig={persistConfig}
                saveZones={saveZones}
                onEditZones={handleEditZones}
              />
            )}
          </div>
          <div className="page-host" hidden={page !== 'settings'}>
            {locked ? (
              <ManagementLock actor={security.actor} onUnlock={() => void ensureUnlocked()} />
            ) : (
              <SettingsPage
                api={api}
                isDemo={isDemo}
                active={page === 'settings'}
                appInfo={appInfo}
                infoError={infoError}
                onRetryInfo={() => void loadInfo()}
                config={config}
                security={security}
                saveConfig={persistConfig}
                onSecurityChanged={applySecurity}
                onDataChanged={reloadAll}
                notify={notify}
                updateGeneral={updateGeneral}
              />
            )}
          </div>
        </div>
      </main>
      <UnlockDialog
        open={unlockOpen}
        api={api}
        actorHint={security.actor}
        onResolved={resolveUnlock}
      />
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
