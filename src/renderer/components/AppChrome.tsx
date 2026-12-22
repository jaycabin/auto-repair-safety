import { useEffect, useState } from 'react';
import { Clock3, LockKeyhole, LockKeyholeOpen, Volume2, VolumeX } from 'lucide-react';
import type { SecurityState } from '../../shared/types';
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
  security: SecurityState;
  muted: boolean;
  onToggleMute: () => void;
  onToggleLock: () => void;
}

export function Topbar({
  page,
  onNavigate,
  pendingCount,
  isDemo,
  running,
  starting,
  security,
  muted,
  onToggleMute,
  onToggleLock,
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
          {security.pinSet ? (
            <button
              type="button"
              className={`topbar-lock ${security.unlocked ? '' : 'is-locked'}`.trim()}
              onClick={onToggleLock}
              aria-label={security.unlocked ? '锁定管理' : '解锁管理'}
              title={security.unlocked ? '锁定管理' : '解锁管理'}
              aria-pressed={!security.unlocked}
            >
              {security.unlocked ? (
                <LockKeyholeOpen size={14} aria-hidden="true" />
              ) : (
                <LockKeyhole size={14} aria-hidden="true" />
              )}
              <span className="topbar-lock-label">{security.unlocked ? '已解锁' : '已锁定'}</span>
            </button>
          ) : null}
          {isDemo ? (
            <span className="mode-tag" title="当前为演示模式：合成画面与模拟检测">
              演示
            </span>
          ) : null}
          <button
            type="button"
            className={`topbar-mute ${muted ? 'is-muted' : ''}`.trim()}
            onClick={onToggleMute}
            aria-label={muted ? '取消静音' : '静音'}
            title={muted ? '取消静音' : '静音'}
            aria-pressed={muted}
          >
            {muted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
          </button>
          <time className="topbar-clock" title="本机时间">
            <Clock3 size={13} aria-hidden="true" />
            {formatClock(now)}
          </time>
        </div>
      </div>
    </header>
  );
}
