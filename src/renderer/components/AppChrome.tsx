import { useEffect, useState } from 'react';
import { Clock3 } from 'lucide-react';
import type { PageKey } from '../appTypes';
import { PAGE_KEYS, PAGE_META } from '../appTypes';
import { formatClock } from '../lib/format';

export interface TopbarProps {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  pendingCount: number;
  isDemo: boolean;
  running: boolean;
  starting: boolean;
}

export function Topbar({
  page,
  onNavigate,
  pendingCount,
  isDemo,
  running,
  starting,
}: TopbarProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const runText = starting ? '启动中' : running ? '监控中' : '待机';

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <button
          type="button"
          className="brand"
          onClick={() => onNavigate('overview')}
          aria-label="安修卫士，返回值班总览"
        >
          <span className="brand-mark" aria-hidden="true">
            安
          </span>
          <span className="brand-copy">
            <span className="brand-name">安修卫士</span>
          </span>
        </button>

        <nav className="main-nav" aria-label="主导航">
          {PAGE_KEYS.map((key) => {
            const active = page === key;
            return (
              <button
                key={key}
                type="button"
                className={`nav-tab ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => onNavigate(key)}
              >
                {PAGE_META[key].label}
              </button>
            );
          })}
        </nav>

        <div className="topbar-side">
          <span
            className={`run-state ${running ? 'is-on' : ''} ${starting ? 'is-starting' : ''}`}
            role="status"
            aria-label={`监测状态：${runText}`}
          >
            <span className="run-dot" aria-hidden="true" />
            {runText}
          </span>
          {pendingCount > 0 ? (
            <button
              type="button"
              className="topbar-pending"
              data-testid="pending-alerts-link"
              onClick={() => onNavigate('events')}
              aria-label={`${pendingCount} 条待处理告警，前往事件中心`}
            >
              <span className="pending-dot" aria-hidden="true" />
              {pendingCount > 99 ? '99+' : pendingCount} 待处理
            </button>
          ) : null}
          {isDemo ? (
            <span className="mode-tag" title="当前为演示模式：合成画面与模拟检测">
              演示
            </span>
          ) : null}
          <time className="topbar-clock" title="本机时间">
            <Clock3 size={13} aria-hidden="true" />
            {formatClock(now)}
          </time>
        </div>
      </div>
    </header>
  );
}
