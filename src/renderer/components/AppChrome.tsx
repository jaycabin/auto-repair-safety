import { useEffect, useState } from 'react';
import {
  Activity,
  Camera,
  Clock3,
  Cpu,
  FlaskConical,
  Gauge,
  Lock,
  MonitorPlay,
  Settings,
  ShieldCheck,
  Siren,
  SlidersHorizontal,
  Video,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { PageKey } from '../appTypes';
import { PAGE_META } from '../appTypes';
import { formatClock } from '../lib/format';

export interface TopbarProps {
  isDemo: boolean;
  running: boolean;
  starting: boolean;
  modelReady: boolean;
  latencyMs: number | null;
  inferenceMs: number | null;
  fps: number;
  sourceLabel: string;
  cameraName: string;
}

export function Topbar({
  isDemo,
  running,
  starting,
  modelReady,
  latencyMs,
  inferenceMs,
  fps,
  sourceLabel,
  cameraName,
}: TopbarProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const monitorText = starting ? '启动中' : running ? '监控中' : '待机';
  const modelText = running ? (modelReady ? '模型就绪' : '模型初始化') : '模型待机';
  const latencyText = running && latencyMs != null ? `${latencyMs} ms` : '—';
  const fpsText = running && fps > 0 ? fps.toFixed(1) : '—';
  const latencyTitle =
    inferenceMs != null
      ? `端到端检测延迟 ${latencyMs ?? '—'} ms · 模型推理 ${inferenceMs} ms`
      : '端到端检测延迟（请求发出到结果返回）';

  return (
    <header className="topbar">
      <div className="topbar-brand">
        <div className="brand-logo" aria-hidden="true">
          <ShieldCheck size={22} strokeWidth={2.2} />
        </div>
        <div className="brand-text">
          <div className="brand-name">
            <span className="brand-cn">安修卫士</span>
            <span className="brand-en">AutoRepair Guard</span>
          </div>
          <div className="brand-tagline">汽修场地人员安全智能检测与提醒</div>
        </div>
      </div>

      <div className="topbar-status" aria-label="运行状态">
        <span className={`status-chip monitor-chip ${running ? 'is-live' : ''} ${starting ? 'is-starting' : ''}`}>
          <span className="status-dot" aria-hidden="true" />
          <span className="status-key">监控</span>
          <span className="status-val">{monitorText}</span>
        </span>
        <span className="status-chip" title="模型加载状态：首次检测成功后显示就绪">
          <Cpu size={13} aria-hidden="true" />
          <span className="status-val">{modelText}</span>
        </span>
        <span className="status-chip" title={latencyTitle}>
          <Gauge size={13} aria-hidden="true" />
          <span className="status-key">延迟</span>
          <span className="status-val num">{latencyText}</span>
        </span>
        <span className="status-chip" title="实际分析帧率（按配置的分析帧率调度）">
          <Activity size={13} aria-hidden="true" />
          <span className="status-key">分析</span>
          <span className="status-val num">{fpsText} FPS</span>
        </span>
        <span className="status-chip status-source" title="当前视频源">
          <Video size={13} aria-hidden="true" />
          <span className="status-val">{sourceLabel}</span>
        </span>
        <span className="status-chip status-camera" title="当前摄像头">
          <Camera size={13} aria-hidden="true" />
          <span className="status-val">{cameraName}</span>
        </span>
      </div>

      <div className="topbar-right">
        {isDemo ? (
          <span className="demo-badge" title="当前未检测到 Electron API，使用内置 mock 数据演示">
            <FlaskConical size={13} aria-hidden="true" />
            演示模式
          </span>
        ) : (
          <span className="live-badge" title="Electron 本机离线运行，数据保存在本机">
            <ShieldCheck size={13} aria-hidden="true" />
            本机离线运行
          </span>
        )}
        <span className="topbar-clock" title="本机时间">
          <Clock3 size={13} aria-hidden="true" />
          <span className="num">{formatClock(now)}</span>
        </span>
      </div>
    </header>
  );
}

interface NavItem {
  key: PageKey;
  icon: LucideIcon;
  desc: string;
}

const NAV_ITEMS: NavItem[] = [
  { key: 'live', icon: MonitorPlay, desc: '实时画面与告警' },
  { key: 'events', icon: Siren, desc: '留证与人工复核' },
  { key: 'rules', icon: SlidersHorizontal, desc: '规则、阈值与区域' },
  { key: 'settings', icon: Settings, desc: '声音、数据与关于' },
];

export function Sidebar({
  page,
  onNavigate,
  openCount,
  isDemo,
  version,
}: {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  openCount: number;
  isDemo: boolean;
  version: string;
}) {
  return (
    <aside className="sidebar" aria-label="主导航">
      <div className="sidebar-inner">
        <div className="nav-section-label">工作台</div>
        <nav className="nav-list">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = page === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className={`nav-item ${active ? 'is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => onNavigate(item.key)}
              >
                <span className="nav-icon" aria-hidden="true">
                  <Icon size={18} strokeWidth={active ? 2.2 : 1.9} />
                </span>
                <span className="nav-text">
                  <span className="nav-label">{PAGE_META[item.key].label}</span>
                  <span className="nav-sub">{item.desc}</span>
                </span>
                {item.key === 'events' && openCount > 0 ? (
                  <span className="nav-badge" aria-label={`${openCount} 条待处理事件`}>
                    {openCount > 99 ? '99+' : openCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-spacer" />

        {isDemo ? (
          <div className="sidebar-demo-card">
            <div className="sidebar-demo-title">
              <FlaskConical size={14} aria-hidden="true" />
              演示模式
            </div>
            <p>合成画面与模拟检测，不连接真实摄像头、模型或数据目录。</p>
          </div>
        ) : (
          <div className="sidebar-privacy">
            <Lock size={14} aria-hidden="true" />
            <div>
              <strong>本地离线运行</strong>
              <span>不接云端 · 不上传视频 · 无人脸识别</span>
            </div>
          </div>
        )}

        <div className="sidebar-foot">
          <span className="sidebar-version">安修卫士 v{version}</span>
          <span className="sidebar-foot-sub">仅检测 · 提醒 · 留证</span>
        </div>
      </div>
    </aside>
  );
}
