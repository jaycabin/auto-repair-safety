import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlaskConical,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import { APP_NAME, APP_VERSION, RULE_META, normalizeConfig } from '../shared/defaults';
import type {
  AppConfig,
  AppInfo,
  EventRecord,
  GeneralSettings,
  ReviewStatus,
  RuleKey,
  SourceConfig,
  Zone,
} from '../shared/types';
import { getApi } from './api';
import { PAGE_KEYS, PAGE_META, type PageKey, type ToastItem, type ToastKind } from './appTypes';
import { AlertBanner } from './components/AlertBanner';
import { Topbar } from './components/AppChrome';
import { Toasts } from './components/Toasts';
import { useMonitor } from './hooks/useMonitor';
import { playAlertTone, speakAlert, stopSpeech } from './lib/audio';
import { SEVERITY_RANK, friendlyError } from './lib/format';
import { EventsPage } from './pages/EventsPage';
import { LivePage } from './pages/LivePage';
import { RulesPage } from './pages/RulesPage';
import { SettingsPage } from './pages/SettingsPage';

function readPageFromHash(): PageKey {
  if (typeof window === 'undefined') return 'live';
  const raw = window.location.hash.replace(/^#\/?/, '');
  return (PAGE_KEYS as string[]).includes(raw) ? (raw as PageKey) : 'live';
}

function BootScreen({
  isDemo,
  bootError,
  booting,
  onRetry,
}: {
  isDemo: boolean;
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
            <div className="boot-tag">汽修场安全值班台</div>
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
            <p className="boot-hint">
              若持续失败，请检查主进程日志与数据目录权限（
              {isDemo ? '当前为浏览器演示模式' : 'Electron 本机模式'}）。
            </p>
          </div>
        ) : (
          <div className="boot-loading" role="status">
            <LoaderCircle size={18} className="spin" aria-hidden="true" />
            <span>正在加载本地配置与模型信息…</span>
          </div>
        )}

        {isDemo ? (
          <div className="boot-mode">
            <FlaskConical size={13} aria-hidden="true" />
            演示模式 · 当前使用内置模拟数据
          </div>
        ) : (
          <div className="boot-mode">
            <ShieldCheck size={13} aria-hidden="true" />
            Electron 本机离线模式 · 数据仅保存在本机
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

  const [alertQueue, setAlertQueue] = useState<EventRecord[]>([]);
  const [alertBusy, setAlertBusy] = useState<'confirm' | 'false_positive' | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [editRequest, setEditRequest] = useState(0);

  const configRef = useRef<AppConfig | null>(null);
  configRef.current = config;
  const toastSeqRef = useRef(0);
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const eventsLoadedRef = useRef(false);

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

  const refreshEventsSilent = useCallback(() => {
    void loadEvents({ silent: true });
  }, [loadEvents]);

  const refreshEvents = useCallback(async () => {
    await loadEvents();
  }, [loadEvents]);

  /* ---------------- 新事件告警：横幅 + 声音 + 语音 ---------------- */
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
    const general = configRef.current?.general;
    const meta = RULE_META[top.type];
    playAlertTone(top.severity, general?.audioEnabled !== false);
    speakAlert(meta?.speech ?? top.message ?? '请立即查看现场', general?.speechEnabled !== false);
    setAlertQueue((prev) => {
      const map = new Map<string, EventRecord>();
      for (const event of prev) map.set(event.id, event);
      for (const event of fresh) map.set(event.id, event);
      return [...map.values()]
        .sort(
          (a, b) =>
            (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
            b.triggeredAt - a.triggeredAt,
        )
        .slice(0, 30);
    });
  }, []);

  /* ---------------- 配置与事件写操作 ---------------- */
  const persistConfig = useCallback(
    async (next: AppConfig): Promise<AppConfig> => {
      const saved = await api.saveConfig(next);
      const normalized = normalizeConfig(saved);
      configRef.current = normalized;
      setConfig(normalized);
      return normalized;
    },
    [api],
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
      void persistConfig({ ...current, activeSource: source }).catch(() => undefined);
    },
    [persistConfig],
  );

  const updateEventReview = useCallback(
    async (id: string, status: ReviewStatus, note?: string): Promise<EventRecord | null> => {
      const updated = await api.updateEventReview(id, status, note);
      if (!updated) throw new Error('事件不存在或已被清空，请刷新事件列表');
      setEvents((prev) =>
        prev.map((event) =>
          event.id === id
            ? { ...event, ...updated, snapshotDataUrl: updated.snapshotDataUrl ?? event.snapshotDataUrl }
            : event,
        ),
      );
      if (status !== 'open') {
        setAlertQueue((prev) => prev.filter((event) => event.id !== id));
      } else {
        setAlertQueue((prev) =>
          prev.map((event) =>
            event.id === id
              ? { ...event, ...updated, snapshotDataUrl: updated.snapshotDataUrl ?? event.snapshotDataUrl }
              : event,
          ),
        );
      }
      return updated;
    },
    [api],
  );

  const clearAllEvents = useCallback(async () => {
    await api.clearEvents();
    setEvents([]);
    setAlertQueue([]);
    setEventsError(null);
    stopSpeech();
  }, [api]);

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
    navigate('live');
    setEditRequest((count) => count + 1);
  }, [navigate]);

  const handleAlertReview = useCallback(
    async (status: 'confirmed' | 'false_positive') => {
      const current = alertQueue[0];
      if (!current || alertBusy) return;
      setAlertBusy(status === 'confirmed' ? 'confirm' : 'false_positive');
      try {
        await updateEventReview(current.id, status);
        setAlertQueue((prev) => prev.filter((event) => event.id !== current.id));
        stopSpeech();
        notify('success', status === 'confirmed' ? '已将告警确认为真实事件。' : '已将告警标记为误报。');
      } catch (error) {
        notify('error', `处理告警失败：${friendlyError(error)}`);
      } finally {
        setAlertBusy(null);
      }
    },
    [alertBusy, alertQueue, notify, updateEventReview],
  );

  const handleAlertClose = useCallback(() => {
    const current = alertQueue[0];
    if (!current) return;
    setAlertQueue((prev) => prev.filter((event) => event.id !== current.id));
    stopSpeech();
  }, [alertQueue]);

  const currentAlert = alertQueue[0] ?? null;
  const openCount = useMemo(
    () => events.filter((event) => event.reviewStatus === 'open').length,
    [events],
  );
  const version = appInfo?.version ?? APP_VERSION;

  /* ---------------- 启动与错误页面 ---------------- */
  if (!config || !camera) {
    if (bootError) {
      return (
        <BootScreen
          isDemo={isDemo}
          bootError={bootError}
          booting={booting}
          onRetry={() => void loadConfig()}
        />
      );
    }
    return <BootScreen isDemo={isDemo} bootError={null} booting={booting} onRetry={() => void loadConfig()} />;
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
        openCount={openCount}
        isDemo={isDemo}
        running={monitor.running}
        starting={monitor.starting}
        cameraName={camera.name}
      />
      {currentAlert ? (
        <AlertBanner
          event={currentAlert}
          queueLength={alertQueue.length}
          busyAction={alertBusy}
          onConfirm={() => void handleAlertReview('confirmed')}
          onFalsePositive={() => void handleAlertReview('false_positive')}
          onClose={handleAlertClose}
        />
      ) : null}
      <main className="app-main" id="main-content" tabIndex={-1}>
        <div className="page-stack">
          <div hidden={page !== 'live'}>
            <LivePage
              active={page === 'live'}
              isDemo={isDemo}
              config={config}
              camera={camera}
              events={events}
              eventsLoading={eventsLoading}
              eventsError={eventsError}
              monitor={monitor}
              editRequest={editRequest}
              notify={notify}
              saveZones={saveZones}
              renameCamera={renameCamera}
              onDemoEvent={handleDemoEvent}
              navigate={navigate}
              onRefreshEvents={refreshEventsSilent}
            />
          </div>
          <div hidden={page !== 'events'}>
            <EventsPage
              api={api}
              isDemo={isDemo}
              events={events}
              loading={eventsLoading}
              error={eventsError}
              onRefresh={refreshEvents}
              onReview={updateEventReview}
              onClear={clearAllEvents}
              notify={notify}
              navigate={navigate}
            />
          </div>
          <div hidden={page !== 'rules'}>
            <RulesPage
              config={config}
              camera={camera}
              isDemo={isDemo}
              liveReady={monitor.running}
              notify={notify}
              saveConfig={persistConfig}
              saveZones={saveZones}
              onEditZones={handleEditZones}
            />
          </div>
          <div hidden={page !== 'settings'}>
            <SettingsPage
              api={api}
              isDemo={isDemo}
              appInfo={appInfo}
              infoError={infoError}
              onRetryInfo={() => void loadInfo()}
              general={config.general}
              notify={notify}
              updateGeneral={updateGeneral}
            />
          </div>
        </div>
        <footer className="app-foot">
          <span>安修卫士 v{version}</span>
          <span>仅做检测、提醒与留证，不替代现场安全管理。</span>
          <span>{isDemo ? '演示模式 · 使用模拟数据' : '本机离线 · 数据不上传'}</span>
        </footer>
      </main>
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
