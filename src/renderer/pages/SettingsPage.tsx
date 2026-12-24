import { useState } from 'react';
import type { CSSProperties } from 'react';
import { BadgeCheck, Database, ScanLine, Speech, Volume2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { APP_NAME, APP_VERSION } from '../../shared/defaults';
import type {
  AppConfig,
  AppInfo,
  AutoRepairApi,
  GeneralSettings,
  SecurityState,
} from '../../shared/types';
import type { ToastKind } from '../appTypes';
import { InlineNotice, PageHeader, Spinner, Toggle } from '../components/ui';
import { getSpeechVoices, playAlertTone, speakAlert } from '../lib/audio';
import { friendlyError } from '../lib/format';
import { speechOptions } from '../lib/reminders';
import { DutyPanel } from '../components/settings/DutyPanel';
import { NotificationsPanel } from '../components/settings/NotificationsPanel';
import { SecurityPanel } from '../components/settings/SecurityPanel';
import { SamplesPanel, StoragePanel } from '../components/settings/StoragePanels';
import { VoicePanel } from '../components/settings/VoicePanel';

export interface SettingsPageProps {
  api: AutoRepairApi;
  isDemo: boolean;
  active: boolean;
  appInfo: AppInfo | null;
  infoError: string | null;
  onRetryInfo: () => void;
  config: AppConfig;
  security: SecurityState;
  saveConfig: (next: AppConfig) => Promise<AppConfig>;
  onSecurityChanged: (state: SecurityState) => void;
  onDataChanged: () => Promise<void> | void;
  notify: (kind: ToastKind, message: string) => void;
  updateGeneral: (patch: Partial<GeneralSettings>) => Promise<unknown>;
}

type ReminderKey = 'audioEnabled' | 'speechEnabled' | 'showSkeleton';

const REMINDER_ROWS: Array<{
  key: ReminderKey;
  icon: LucideIcon;
  title: string;
}> = [
  { key: 'audioEnabled', icon: Volume2, title: '提示音' },
  { key: 'speechEnabled', icon: Speech, title: '中文语音播报' },
  { key: 'showSkeleton', icon: ScanLine, title: '骨架叠加' },
];

function platformLabel(platform: string): string {
  switch (platform) {
    case 'win32':
      return 'Windows';
    case 'darwin':
      return 'macOS';
    case 'linux':
      return 'Linux';
    case 'browser-demo':
      return '浏览器演示（mock）';
    default:
      return platform || '未知';
  }
}

export function SettingsPage({
  api,
  isDemo,
  active,
  appInfo,
  infoError,
  onRetryInfo,
  config,
  security,
  saveConfig,
  onSecurityChanged,
  onDataChanged,
  notify,
  updateGeneral,
}: SettingsPageProps) {
  const general = config.general;
  const [savingKey, setSavingKey] = useState<ReminderKey | null>(null);

  const version = appInfo?.version ?? APP_VERSION;

  const handleToggle = async (key: ReminderKey, next: boolean) => {
    if (savingKey) return;
    setSavingKey(key);
    try {
      await updateGeneral({ [key]: next } as Partial<GeneralSettings>);
      const label = key === 'audioEnabled' ? '提示音' : key === 'speechEnabled' ? '中文语音' : '骨架叠加';
      notify('success', `${label}已${next ? '开启' : '关闭'}，设置已保存。`);
      if (key === 'audioEnabled' && next) playAlertTone('medium', true);
      if (key === 'speechEnabled' && next) {
        if (getSpeechVoices().length === 0) {
          notify('info', '设置已保存，但当前系统未检测到可用语音；请在系统安装语音引擎（如 speech-dispatcher）后再试听。');
        } else {
          speakAlert('中文语音提醒已开启', true);
        }
      }
    } catch (error) {
      notify('error', `保存设置失败：${friendlyError(error)}`);
    } finally {
      setSavingKey(null);
    }
  };

  const handleTestTone = () => {
    if (!general.audioEnabled) {
      notify('info', '请先开启「提示音」。');
      return;
    }
    playAlertTone('high', true, general.audioVolume);
    notify('info', '正在播放提示音。');
  };

  const handleTestSpeech = () => {
    if (!general.speechEnabled) {
      notify('info', '请先开启「中文语音播报」。');
      return;
    }
    if (getSpeechVoices().length === 0) {
      notify('error', '当前系统未检测到可用语音引擎/音色；请安装 speech-dispatcher 与中文语音后重试。');
      return;
    }
    const started = speakAlert('检测到疑似人员跌倒，请立即查看。', true, speechOptions(general));
    if (!started) {
      notify('error', '语音播报启动失败，请检查系统语音引擎。');
      return;
    }
    notify('info', '正在播放语音提醒。');
  };

  return (
    <div className="page settings-page" data-testid="page-settings">
      <PageHeader title="系统设置" />

      <div className="settings-column">
        <section className="sheet reveal" style={{ '--i': 0 } as CSSProperties} aria-label="提醒与叠加">
          <header className="sheet-head">
            <h2>提醒与叠加</h2>
          </header>
          <div className="setting-list">
            {REMINDER_ROWS.map((row) => {
              const Icon = row.icon;
              const checked = Boolean(general[row.key]);
              const busy = savingKey === row.key;
              return (
                <div key={row.key} className="setting-row" data-testid={`setting-${row.key}`}>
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
                    onChange={(next) => void handleToggle(row.key, next)}
                    label={`${row.title}：${checked ? '已开启' : '已关闭'}`}
                    busy={busy}
                    disabled={savingKey !== null && !busy}
                  />
                </div>
              );
            })}
          </div>
          <VoicePanel general={general} updateGeneral={updateGeneral} notify={notify} />
          <div className="setting-tests">
            <span className="setting-tests-label">试听</span>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={handleTestTone}
              disabled={!general.audioEnabled}
              title={general.audioEnabled ? '试听提示音' : '提示音已关闭'}
            >
              <Volume2 size={14} aria-hidden="true" />
              提示音
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={handleTestSpeech}
              disabled={!general.speechEnabled}
              title={general.speechEnabled ? '试听中文语音' : '中文语音已关闭'}
            >
              <Speech size={14} aria-hidden="true" />
              语音
            </button>
          </div>
        </section>

        <DutyPanel
          config={config}
          saveConfig={saveConfig}
          notify={notify}
          capabilities={appInfo?.capabilities}
          platform={appInfo?.platform}
        />

        <NotificationsPanel api={api} config={config} saveConfig={saveConfig} notify={notify} />

        <StoragePanel
          api={api}
          active={active}
          isDemo={isDemo}
          config={config}
          appInfo={appInfo}
          saveConfig={saveConfig}
          notify={notify}
          onDataChanged={onDataChanged}
        />

        <SamplesPanel api={api} active={active} notify={notify} />

        <SecurityPanel
          api={api}
          active={active}
          security={security}
          onSecurityChanged={onSecurityChanged}
          notify={notify}
        />

        <section className="sheet reveal" style={{ '--i': 5 } as CSSProperties} aria-label="模型来源与许可">
          <header className="sheet-head">
            <h2>模型来源与许可</h2>
            {appInfo ? <span className="sheet-head-note">{appInfo.models.length} 个本地模型</span> : null}
          </header>

          {infoError ? (
            <div className="sheet-pad">
              <InlineNotice
                tone="error"
                action={
                  <button type="button" className="btn btn-xs btn-outline" onClick={onRetryInfo}>
                    重试
                  </button>
                }
              >
                <strong>应用信息读取失败：</strong>
                {infoError}
              </InlineNotice>
            </div>
          ) : !appInfo ? (
            <div className="loading-row">
              <Spinner size={18} />
              <span>正在读取应用信息…</span>
            </div>
          ) : (
            <div className="model-list">
              {appInfo.models.map((model) => {
                const agpl = /agpl/i.test(model.license);
                return (
                  <div key={model.file} className="model-row">
                    <div className="model-head">
                      <div className="model-name">
                        <Database size={14} aria-hidden="true" />
                        <span>{model.name}</span>
                        <code className="model-file">{model.file}</code>
                      </div>
                      <span className={`license-tag ${agpl ? 'is-agpl' : ''}`}>{model.license}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="sheet settings-about reveal" style={{ '--i': 3 } as CSSProperties} aria-label="关于与使用边界">
          <header className="sheet-head">
            <h2>关于与使用边界</h2>
            <span className="version-label">
              <BadgeCheck size={14} aria-hidden="true" />
              v{version}
            </span>
          </header>

          <div className="about-compact">
            <span className="brand-mark" aria-hidden="true">
              安
            </span>
            <div className="about-copy">
              <div className="about-name">{appInfo?.appName ?? APP_NAME}</div>
            </div>
          </div>

          <dl className="about-meta">
            <div>
              <dt>运行模式</dt>
              <dd>
                {isDemo
                  ? '浏览器演示（mock）'
                  : appInfo?.isPackaged
                    ? 'Electron 安装版（本机）'
                    : 'Electron 开发运行（本机）'}
              </dd>
            </div>
            <div>
              <dt>平台</dt>
              <dd>{platformLabel(appInfo?.platform ?? (isDemo ? 'browser-demo' : '未知'))}</dd>
            </div>
            <div>
              <dt>数据策略</dt>
              <dd>本地存储 · 默认不上云</dd>
            </div>
            <div>
              <dt>检测能力</dt>
              <dd>16 条规则 · 7 条扩展（实验性，默认关闭）</dd>
            </div>
          </dl>

          <details className="about-details">
            <summary>许可、隐私与免责声明</summary>
            <div className="about-details-body">
              {appInfo?.models.length ? (
                <div className="about-licenses">
                  <strong>模型来源与许可</strong>
                  {appInfo.models.map((model) => (
                    <p key={model.file}>
                      {model.name}（{model.file}）：{model.description} 来源：{model.source}。许可：{model.license}。
                      {/agpl/i.test(model.license)
                        ? ' AGPL-3.0：正式商业分发前需评估商业授权，或替换为宽松许可模型。'
                        : ''}
                    </p>
                  ))}
                  <p>
                    模型随应用本地打包，推理在本机 CPU 上完成，不联网、不上传画面。许可证与上游来源详见
                    README 与模型说明；本项目用于技术验证，不构成对现场准确率的承诺。
                  </p>
                </div>
              ) : null}

              <div className="statement-body">
                <p>
                  <strong>无现场数据：</strong>本期使用公开模型与公开权重作为冷启动基线，未在汽修车间/检测线数据上训练与验证；所有阈值仅为初始经验值，需现场采集、标注与调优后重新评估。
                </p>
                <p>
                  <strong>可见证据原则：</strong>遮挡、逆光、距离过远导致无法判定时，界面显示「无法判定」且不记为违规；系统只基于可见证据提示。
                </p>
                <p>
                  <strong>演示模式：</strong>在无 Electron API 时使用合成画面与模拟事件，仅用于前端验证与展示，不代表真实检测效果。
                </p>
                <p>
                  <strong>检测能力边界（v1.2）：</strong>模型检测覆盖安全帽、反光背心、手机与车辆（COCO car / motorcycle / bus / truck）；姿态与像素启发式覆盖跌倒、奔跑、睡岗、攀爬、吸烟、护目镜、手套、口罩、火焰与烟雾；禁区与人数超限为几何/计数规则。护目镜、手套、口罩、火焰、烟雾、人数超限与车辆接近均为实验性能力（默认关闭），受视角、光照、遮挡、镜头抖动与车型影响，误报率需现场验证；系统未内置专用火焰/烟雾或扩展 PPE 模型，所有事件必须人工复核。
                </p>
                <p>
                  <strong>标注视频导出：</strong>仅在用户手动开始后，将当前画面与检测标注在离屏 Canvas 中合成并录制为 WebM，再由本机 FFmpeg 转码为 H.264 MP4 保存到用户选择的位置；全程不采集麦克风/音频、不自动上传、不后台录制。为保障与实时推理并行时录制稳定，录制画布最高 640×360（保持原始画面宽高比），导出的 MP4 沿用该尺寸。导出成功会写入本机操作记录。
                </p>
                <p>
                  <strong>通知与联网：</strong>默认完全离线；启用「通知集成」后，仅将事件标题、时间、工位与规则等文本发送到用户配置的 Webhook，不发送图片或视频，可随时关闭。
                </p>
              </div>

              <ul className="statement-list">
                <li>不采集人脸身份、不做人脸识别、不录音、不自动保存连续录像；仅事件触发时保存快照及前后各约 3 秒的短视频片段；用户主动导出的标注视频不含音频，仅写入用户选定的本地文件。</li>
                <li>数据保存在本机数据目录，不接入云端；作业现场应进行告知并取得必要知情同意。</li>
                <li>管理 PIN 仅以加盐哈希保存在本机，操作记录保存在本机审计文件，均不进入备份。</li>
                <li>系统只做「检测 + 提醒 + 留证」，不自动处罚、不替代现场安全管理，不能作为处罚或事故责任认定依据。</li>
                <li>「疑似跌倒」「疑似使用手机」等均为启发式判断，必须由现场人员核实确认。</li>
              </ul>

              <div className="disclaimer-box">
                <strong>免责声明</strong>
                <p>
                  {appInfo?.disclaimer ||
                    '本系统仅提供检测、提醒与留证辅助，不保证识别结果的完整性或准确性，不替代现场安全管理制度与人员判断。'}
                </p>
              </div>
            </div>
          </details>
        </section>
      </div>
    </div>
  );
}
