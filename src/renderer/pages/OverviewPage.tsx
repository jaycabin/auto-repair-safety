import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowRight, Camera, Clock3, RefreshCw } from 'lucide-react';
import { RULE_KEYS, RULE_META } from '../../shared/defaults';
import type { CameraProfile, EventRecord } from '../../shared/types';
import type { PageKey } from '../appTypes';
import type { MonitorController } from '../hooks/useMonitor';
import {
  InlineNotice,
  ReviewBadge,
  RULE_ICON,
  SeverityBadge,
  sortBySeverity,
} from '../components/ui';
import {
  SEVERITY_LABEL,
  eventMessage,
  eventTitle,
  formatClock,
  formatShortDateTime,
  isToday,
  ruleMeta,
} from '../lib/format';

export interface OverviewPageProps {
  events: EventRecord[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  monitor: Pick<MonitorController, 'running' | 'starting' | 'sourceLabel'>;
  camera: CameraProfile;
  navigate: (page: PageKey) => void;
  onOpenEvent: (id: string) => void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Counts up or down with a short ease-out; reduced-motion users see the value immediately. */
function AnimatedNumber({ value }: { value: number }) {
  const [display, setDisplay] = useState(value);
  const previousRef = useRef(value);

  useEffect(() => {
    const from = previousRef.current;
    previousRef.current = value;
    if (prefersReducedMotion() || from === value) {
      setDisplay(value);
      return undefined;
    }
    let frame = 0;
    const started = performance.now();
    const duration = 560;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - started) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(Math.round(from + (value - from) * eased));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return <span className="num">{display}</span>;
}

/** Bars start at zero and grow once the dashboard data is on screen. */
function GrowBar({ ratio, delay }: { ratio: number; delay: number }) {
  const [grown, setGrown] = useState(false);

  useEffect(() => {
    if (prefersReducedMotion()) {
      setGrown(true);
      return undefined;
    }
    const timer = window.setTimeout(() => setGrown(true), 120 + delay);
    return () => window.clearTimeout(timer);
  }, [delay]);

  return (
    <span className="rule-bar" aria-hidden="true">
      <span
        className="rule-bar-fill"
        style={{ transform: `scaleX(${grown ? ratio : 0})` }}
      />
    </span>
  );
}

export function OverviewPage({
  events,
  loading,
  error,
  onRefresh,
  monitor,
  camera,
  navigate,
  onOpenEvent,
}: OverviewPageProps) {
  const sorted = useMemo(
    () => [...events].sort((a, b) => b.triggeredAt - a.triggeredAt),
    [events],
  );
  const todayEvents = useMemo(() => sorted.filter((event) => isToday(event.triggeredAt)), [sorted]);
  const openEvents = useMemo(
    () => sortBySeverity(events.filter((event) => event.reviewStatus === 'open')),
    [events],
  );
  const currentAlert = openEvents[0] ?? null;
  const pendingCount = openEvents.length;

  const todayConfirmed = todayEvents.filter((event) => event.reviewStatus === 'confirmed').length;
  const todayFalsePositive = todayEvents.filter(
    (event) => event.reviewStatus === 'false_positive',
  ).length;

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const key of RULE_KEYS) counts[key] = 0;
    for (const event of todayEvents) counts[event.type] = (counts[event.type] ?? 0) + 1;
    return counts;
  }, [todayEvents]);
  const maxTypeCount = Math.max(1, ...RULE_KEYS.map((key) => typeCounts[key] ?? 0));

  const recentEvents = sorted.slice(0, 4);
  const hasDashboard = events.length > 0 || monitor.running || monitor.starting;
  const quiet = !hasDashboard && !monitor.running && !monitor.starting;
  const heroTitle = currentAlert
    ? eventTitle(currentAlert).replace(/^\[演示\]\s*/, '')
    : null;

  const heroState = currentAlert
    ? 'alert'
    : monitor.starting
      ? 'starting'
      : monitor.running
        ? 'live'
        : 'idle';
  const heroKey = currentAlert?.id ?? heroState;

  const kpis: Array<{ label: string; value: number; urgent?: boolean }> = [
    { label: '今日告警', value: todayEvents.length },
    { label: '待处理', value: pendingCount, urgent: pendingCount > 0 },
    { label: '今日已确认', value: todayConfirmed },
    { label: '今日误报', value: todayFalsePositive },
  ];

  return (
    <div className={`page overview-page ${quiet ? 'is-quiet' : ''}`.trim()} data-testid="page-overview">
      <h1 className="visually-hidden">值班总览</h1>

      <section
        className={`overview-hero is-${heroState} ${currentAlert ? `sev-${currentAlert.severity}` : ''}`}
        aria-labelledby="overview-hero-title"
        data-testid="overview-hero"
      >
        <div className="hero-main" key={heroKey}>
          <div className="hero-label">
            <span className="hero-pulse" aria-hidden="true" />
            {currentAlert ? (
              <>
                <span className="hero-severity">{SEVERITY_LABEL[currentAlert.severity]}</span>
                <span>当前待处理告警</span>
              </>
            ) : heroState === 'starting' ? (
              <span>正在启动</span>
            ) : heroState === 'live' ? (
              <span>实时监控中</span>
            ) : (
              <span>监控待机</span>
            )}
          </div>

          <h2 id="overview-hero-title" className="hero-title">
            {heroTitle
              ? heroTitle
              : heroState === 'starting'
                ? '正在启动监控'
                : heroState === 'live'
                  ? '实时监控中'
                  : '尚未开始监控'}
          </h2>

          {currentAlert ? (
            <>
              <p className="hero-message">{eventMessage(currentAlert)}</p>
              <div className="hero-meta">
                <span>
                  <Camera size={13} aria-hidden="true" />
                  {currentAlert.cameraName || currentAlert.cameraId}
                </span>
                <span>
                  <Clock3 size={13} aria-hidden="true" />
                  {formatClock(currentAlert.triggeredAt)}
                </span>
                <span>规则：{ruleMeta(currentAlert.type).label}</span>
              </div>
            </>
          ) : (
            <p className="hero-message">
              {heroState === 'starting'
                ? '正在连接视频源并加载本地模型，请稍候。'
                : heroState === 'live'
                  ? `${camera.name} · ${monitor.sourceLabel} · 画面、检测框与区域叠加在实时画面中查看。`
                  : '从实时画面选择视频源开始检测；告警、快照与复核记录只保存在本机。'}
            </p>
          )}
        </div>

        <div className="hero-actions" key={`${heroKey}-actions`}>
          {currentAlert ? (
            <>
              {pendingCount > 1 ? (
                <span className="hero-queue">共 {pendingCount} 条待处理</span>
              ) : (
                <span className="hero-queue">等待现场核实</span>
              )}
              <button
                type="button"
                className="hero-cta"
                onClick={() => onOpenEvent(currentAlert.id)}
              >
                去事件中心处理
                <ArrowRight size={16} aria-hidden="true" />
              </button>
            </>
          ) : (
            <button type="button" className="hero-cta" onClick={() => navigate('live')}>
              {heroState === 'live' || heroState === 'starting' ? '打开实时画面' : '前往实时画面'}
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </section>

      {error ? (
        <InlineNotice
          tone="error"
          action={
            <button type="button" className="btn btn-xs btn-outline" onClick={onRefresh}>
              <RefreshCw size={13} aria-hidden="true" />
              重试
            </button>
          }
        >
          <strong>事件读取失败：</strong>
          {error}
        </InlineNotice>
      ) : null}

      {hasDashboard ? (
        <>
          <section className="overview-kpis reveal" style={{ '--i': 1 } as CSSProperties} aria-label="今日告警概览">
            {kpis.map((kpi) => (
              <div key={kpi.label} className={`kpi ${kpi.urgent ? 'is-urgent' : ''}`}>
                <div className="kpi-value">
                  <AnimatedNumber value={kpi.value} />
                </div>
                <div className="kpi-label">{kpi.label}</div>
              </div>
            ))}
          </section>

          <div className="overview-lower">
            <section
              className="overview-block recent-block reveal"
              style={{ '--i': 2 } as CSSProperties}
              aria-labelledby="overview-recent-title"
            >
              <header className="overview-block-head">
                <h2 id="overview-recent-title">最近告警</h2>
                {events.length > 0 ? (
                  <button type="button" className="link-btn" onClick={() => navigate('events')}>
                    查看全部
                  </button>
                ) : null}
              </header>

              {loading && recentEvents.length === 0 ? (
                <div className="overview-empty">正在读取事件…</div>
              ) : recentEvents.length === 0 ? (
                <div className="overview-empty">暂无告警记录。</div>
              ) : (
                <div className="recent-list">
                  {recentEvents.map((event, index) => (
                    <button
                      key={event.id}
                      type="button"
                      className="recent-row reveal"
                      style={{ '--i': index } as CSSProperties}
                      onClick={() => onOpenEvent(event.id)}
                      aria-label={`查看告警：${eventTitle(event)}`}
                    >
                      <span className="recent-copy">
                        <span className="recent-title">{eventTitle(event)}</span>
                        <span className="recent-meta">
                          {formatShortDateTime(event.triggeredAt)} ·{' '}
                          {event.cameraName || event.cameraId} · 人员 #{event.trackId}
                        </span>
                      </span>
                      <span className="recent-badges">
                        <SeverityBadge severity={event.severity} short />
                        <ReviewBadge status={event.reviewStatus} />
                      </span>
                      <ArrowRight size={14} className="recent-arrow" aria-hidden="true" />
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section
              className="overview-block rules-block reveal"
              style={{ '--i': 3 } as CSSProperties}
              aria-labelledby="overview-rules-title"
            >
              <header className="overview-block-head">
                <h2 id="overview-rules-title">按规则</h2>
                <span className="overview-block-note">今日告警</span>
              </header>

              {todayEvents.length === 0 ? (
                <div className="overview-empty">今日暂无告警。</div>
              ) : (
                <div className="rule-bars">
                  {RULE_KEYS.map((key, index) => {
                    const Icon = RULE_ICON[key];
                    const count = typeCounts[key] ?? 0;
                    return (
                      <div
                        key={key}
                        className="rule-bar-row"
                        title={`${RULE_META[key].label}：${count} 条`}
                      >
                        <span className="rule-bar-name">
                          <Icon size={13} aria-hidden="true" />
                          {RULE_META[key].shortLabel}
                        </span>
                        <GrowBar ratio={count / maxTypeCount} delay={index * 55} />
                        <span className={`rule-bar-count num ${count === 0 ? 'is-zero' : ''}`}>
                          {count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </>
      ) : loading ? (
        <div className="overview-empty overview-loading">正在读取本地事件…</div>
      ) : null}
    </div>
  );
}
