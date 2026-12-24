import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { ArrowUpToLine, Info, Keyboard, Maximize2, Minimize2, Power, RefreshCw } from 'lucide-react';
import type { AppConfig, DutySettings, PlatformCapabilities } from '../../../shared/types';
import type { ToastKind } from '../../appTypes';
import { Toggle } from '../ui';

type DutyToggleKey =
  | 'autoLaunch'
  | 'minimizeToTray'
  | 'alwaysOnTop'
  | 'startFullscreen'
  | 'muteShortcut'
  | 'rotateCameras';

const DUTY_ROWS: Array<{
  key: DutyToggleKey;
  icon: typeof Power;
  title: string;
}> = [
  { key: 'autoLaunch', icon: Power, title: '开机自启' },
  { key: 'minimizeToTray', icon: Minimize2, title: '关闭到托盘' },
  { key: 'alwaysOnTop', icon: ArrowUpToLine, title: '窗口置顶' },
  { key: 'startFullscreen', icon: Maximize2, title: '全屏启动' },
  { key: 'muteShortcut', icon: Keyboard, title: '全局静音快捷键' },
  { key: 'rotateCameras', icon: RefreshCw, title: '多工位轮巡' },
];

export function DutyPanel({
  config,
  saveConfig,
  notify,
  capabilities,
  platform,
}: {
  config: AppConfig;
  saveConfig: (next: AppConfig) => Promise<AppConfig>;
  notify: (kind: ToastKind, message: string) => void;
  capabilities?: PlatformCapabilities;
  platform?: string;
}) {
  const [busyKey, setBusyKey] = useState<keyof DutySettings | null>(null);
  const [rotateDraft, setRotateDraft] = useState(String(config.duty.rotateSec));

  useEffect(() => {
    setRotateDraft(String(config.duty.rotateSec));
  }, [config.duty.rotateSec]);

  const toggle = async (key: DutyToggleKey, next: boolean) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      await saveConfig({ ...config, duty: { ...config.duty, [key]: next } });
    } catch (error) {
      notify('error', `保存设置失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusyKey(null);
    }
  };

  const commitRotateSec = async () => {
    const value = Math.round(Number(rotateDraft));
    if (!Number.isFinite(value) || value < 10 || value > 300) {
      setRotateDraft(String(config.duty.rotateSec));
      return;
    }
    if (value === config.duty.rotateSec) return;
    try {
      await saveConfig({ ...config, duty: { ...config.duty, rotateSec: value } });
    } catch (error) {
      setRotateDraft(String(config.duty.rotateSec));
      notify('error', `保存设置失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /* 只显示与当前生效设置相关且确实不可用的平台状态；正常时不占位置。 */
  const notes: string[] = [];
  if (config.duty.minimizeToTray && capabilities && !capabilities.trayActive) {
    notes.push('托盘不可用，关闭窗口将直接退出');
  }
  if (config.duty.muteShortcut && capabilities && !capabilities.muteShortcut) {
    notes.push(
      capabilities.sessionType === 'wayland'
        ? '全局快捷键未注册（Wayland 会话）'
        : '全局快捷键未注册，可能被其他程序占用',
    );
  }
  if (
    platform === 'linux' &&
    capabilities?.sessionType === 'wayland' &&
    config.duty.minimizeToTray &&
    capabilities.trayActive
  ) {
    notes.push('Wayland 会话下托盘取决于桌面环境');
  }

  return (
    <section className="sheet reveal" style={{ '--i': 2 } as CSSProperties} aria-label="值班与窗口">
      <header className="sheet-head">
        <h2>值班与窗口</h2>
      </header>
      <div className="setting-list">
        {DUTY_ROWS.map((row) => {
          const Icon = row.icon;
          const checked = Boolean(config.duty[row.key]);
          return (
            <div key={row.key} className="setting-row" data-testid={`duty-${row.key}`}>
              <span className="setting-icon" aria-hidden="true">
                <Icon size={18} />
              </span>
              <span className="setting-text">
                <span className="setting-title">
                  {row.title}
                  <span className={`setting-state ${checked ? 'on' : 'off'}`}>
                    {checked ? '已开启' : '已关闭'}
                  </span>
                </span>
              </span>
              <Toggle
                checked={checked}
                onChange={(next) => void toggle(row.key, next)}
                label={`${row.title}：${checked ? '已开启' : '已关闭'}`}
                busy={busyKey === row.key}
                disabled={busyKey !== null && busyKey !== row.key}
              />
            </div>
          );
        })}
      </div>
      {config.duty.rotateCameras ? (
        <label className="duty-rotation">
          <span>轮巡间隔</span>
          <span className="unit-input">
            <input
              type="number"
              className="input"
              min={10}
              max={300}
              value={rotateDraft}
              onChange={(event) => setRotateDraft(event.target.value)}
              onBlur={() => void commitRotateSec()}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Enter') void commitRotateSec();
              }}
              aria-label="轮巡间隔（秒）"
            />
            <span className="unit">秒</span>
          </span>
        </label>
      ) : null}
      {config.duty.muteShortcut ? (
        <div className="duty-shortcut">
          <Keyboard size={14} aria-hidden="true" />
          <kbd>Ctrl</kbd>
          <span>+</span>
          <kbd>Shift</kbd>
          <span>+</span>
          <kbd>M</kbd>
        </div>
      ) : null}
      {notes.length ? (
        <div className="duty-notes">
          {notes.map((note) => (
            <p key={note} className="duty-note" role="status">
              <Info size={13} aria-hidden="true" />
              <span>{note}</span>
            </p>
          ))}
        </div>
      ) : null}
    </section>
  );
}
