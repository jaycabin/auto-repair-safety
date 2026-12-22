import { useEffect, useState } from 'react';
import { Camera, Clock3 } from 'lucide-react';
import type { PageKey } from '../appTypes';
import { PAGE_KEYS, PAGE_META } from '../appTypes';
import { formatClock } from '../lib/format';

export interface TopbarProps {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  openCount: number;
  isDemo: boolean;
  running: boolean;
  starting: boolean;
  cameraName: string;
}

export function Topbar({
  page,
  onNavigate,
  openCount,
  isDemo,
  running,
  starting,
  cameraName,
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
          onClick={() => onNavigate('live')}
          aria-label="安修卫士，返回实时监控"
        >
          <span className="brand-mark" aria-hidden="true">
            安
          </span>
          <span className="brand-copy">
            <span className="brand-name">安修卫士</span>
            <span className="brand-tagline">汽修场安全值班台</span>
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
                {key === 'events' && openCount > 0 ? (
                  <span className="nav-count" aria-label={`${openCount} 条待处理事件`}>
                    {openCount > 99 ? '99+' : openCount}
                  </span>
                ) : null}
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
          <span className="topbar-camera" title="当前摄像头">
            <Camera size={13} aria-hidden="true" />
            {cameraName}
          </span>
          <span className={`mode-label ${isDemo ? 'is-demo' : ''}`}>
            {isDemo ? '演示模式' : '本机离线'}
          </span>
          <time className="topbar-clock" title="本机时间">
            <Clock3 size={13} aria-hidden="true" style={{ display: 'inline', marginRight: 5 }} />
            {formatClock(now)}
          </time>
        </div>
      </div>
    </header>
  );
}
