import { useState } from 'react';
import {
  BadgeCheck,
  CloudOff,
  Database,
  FileText,
  FolderOpen,
  HardDrive,
  Info,
  Lock,
  Scale,
  ScanLine,
  ShieldCheck,
  Speech,
  TriangleAlert,
  Volume2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { APP_NAME, APP_VERSION } from '../../shared/defaults';
import type { AppInfo, AutoRepairApi, GeneralSettings } from '../../shared/types';
import type { ToastKind } from '../appTypes';
import {
  Badge,
  InlineNotice,
  PageHeader,
  Spinner,
  Toggle,
} from '../components/ui';
import { playAlertTone, speakAlert } from '../lib/audio';
import { friendlyError } from '../lib/format';

export interface SettingsPageProps {
  api: AutoRepairApi;
  isDemo: boolean;
  appInfo: AppInfo | null;
  infoError: string | null;
  onRetryInfo: () => void;
  general: GeneralSettings;
  notify: (kind: ToastKind, message: string) => void;
  updateGeneral: (patch: Partial<GeneralSettings>) => Promise<unknown>;
}

type ReminderKey = 'audioEnabled' | 'speechEnabled' | 'showSkeleton';

const REMINDER_ROWS: Array<{
  key: ReminderKey;
  icon: LucideIcon;
  title: string;
  desc: string;
}> = [
  {
    key: 'audioEnabled',
    icon: Volume2,
    title: '提示音',
    desc: '事件触发时播放 Web Audio 实时合成的提示音；高/中/低优先级使用不同节奏，无外部音频文件。',
  },
  {
    key: 'speechEnabled',
    icon: Speech,
    title: '中文语音播报',
    desc: '通过系统 SpeechSynthesis 播报中文提醒。语音引擎不可用或被策略拦截时静默降级，仅保留提示音。',
  },
  {
    key: 'showSkeleton',
    icon: ScanLine,
    title: '骨架叠加',
    desc: '在实时画面中叠加 17 个关键点骨架，便于观察姿态与遮挡情况；关闭后只显示人员框与中文状态标签。',
  },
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
  appInfo,
  infoError,
  onRetryInfo,
  general,
  notify,
  updateGeneral,
}: SettingsPageProps) {
  const [savingKey, setSavingKey] = useState<ReminderKey | null>(null);
  const [openingDir, setOpeningDir] = useState(false);

  const version = appInfo?.version ?? APP_VERSION;

  const handleToggle = async (key: ReminderKey, next: boolean) => {
    if (savingKey) return;
    setSavingKey(key);
    try {
      await updateGeneral({ [key]: next } as Partial<GeneralSettings>);
      const label = key === 'audioEnabled' ? '提示音' : key === 'speechEnabled' ? '中文语音' : '骨架叠加';
      notify('success', `${label}已${next ? '开启' : '关闭'}，设置已保存。`);
      if (key === 'audioEnabled' && next) playAlertTone('medium', true);
      if (key === 'speechEnabled' && next) speakAlert('中文语音提醒已开启', true);
    } catch (error) {
      notify('error', `保存设置失败：${friendlyError(error)}`);
    } finally {
      setSavingKey(null);
    }
  };

  const handleTestTone = () => {
    if (!general.audioEnabled) {
      notify('info', '请先开启「提示音」后再试听。');
      return;
    }
    playAlertTone('high', true);
    notify('info', '已播放高优先级提示音（Web Audio 合成）。');
  };

  const handleTestSpeech = () => {
    if (!general.speechEnabled) {
      notify('info', '请先开启「中文语音播报」后再试听。');
      return;
    }
    speakAlert('检测到疑似人员跌倒，请立即查看。', true);
    notify('info', '已请求中文语音播报；若系统没有可用语音引擎，将静默降级。');
  };

  const handleOpenDir = async () => {
    if (openingDir) return;
    if (isDemo) {
      notify('info', '演示模式没有本地数据目录；配置保存在浏览器 localStorage，事件与快照仅保存在当前页面内存。');
      return;
    }
    setOpeningDir(true);
    try {
      await api.openDataDir();
      notify('success', '已打开本地数据目录。');
    } catch (error) {
      notify('error', `打开数据目录失败：${friendlyError(error)}`);
    } finally {
      setOpeningDir(false);
    }
  };

  return (
    <div className="page settings-page" data-testid="page-settings">
      <PageHeader
        eyebrow="SYSTEM & ABOUT · 04"
        title="系统设置"
        description="提醒方式、本地数据目录、模型来源与许可，以及使用边界与免责声明。"
        actions={
          <span className="version-chip">
            <BadgeCheck size={14} aria-hidden="true" />
            {APP_NAME} v{version}
          </span>
        }
      />

      {isDemo ? (
        <div className="page-note">
          <TriangleAlert size={14} aria-hidden="true" />
          演示模式：本页的提醒开关会立即作用于模拟检测与演示告警；数据目录、模型与事件均为模拟数据，不会读写本机文件。
        </div>
      ) : null}

      <div className="settings-grid">
        <div className="settings-main">
          <section className="card settings-card" aria-label="提醒与叠加">
            <header className="card-head">
              <div className="card-head-title">
                <span className="card-icon amber">
                  <Volume2 size={15} aria-hidden="true" />
                </span>
                <h2 className="card-title">提醒与叠加</h2>
              </div>
              <span className="card-head-note">开关即时保存到配置</span>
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
                      <span className="setting-desc">{row.desc}</span>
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
            <div className="setting-tests">
              <span className="setting-tests-label">试听 / 预览：</span>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                onClick={handleTestTone}
                disabled={!general.audioEnabled}
                title={general.audioEnabled ? '播放高优先级合成提示音' : '提示音已关闭'}
              >
                <Volume2 size={14} aria-hidden="true" />
                试听提示音
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                onClick={handleTestSpeech}
                disabled={!general.speechEnabled}
                title={general.speechEnabled ? '播报示例中文提醒' : '中文语音已关闭'}
              >
                <Speech size={14} aria-hidden="true" />
                试听语音
              </button>
              <span className="setting-tests-hint">提示音与语音只在本机播放，不录音、不上传。</span>
            </div>
          </section>

          <section className="card settings-card" aria-label="数据与存储">
            <header className="card-head">
              <div className="card-head-title">
                <span className="card-icon cyan">
                  <Database size={15} aria-hidden="true" />
                </span>
                <h2 className="card-title">数据与存储</h2>
              </div>
              <button
                type="button"
                data-testid="open-data-dir"
                className="btn btn-sm btn-outline"
                onClick={() => void handleOpenDir()}
                disabled={openingDir}
                title="在系统文件管理器中打开本机数据目录"
              >
                {openingDir ? <Spinner size={14} /> : <FolderOpen size={14} aria-hidden="true" />}
                打开数据目录
              </button>
            </header>

            {isDemo ? (
              <div className="storage-demo">
                <Info size={15} aria-hidden="true" />
                <div>
                  <strong>演示模式不写入本地磁盘。</strong>
                  <p>
                    配置保存在浏览器 localStorage（键名 arg.demo.config.v1），事件与快照仅保存在当前页面内存，刷新后事件清空。真实
                    Electron 模式会使用下方路径（userData）保存 config.json、events.json 与 snapshots/。
                  </p>
                </div>
              </div>
            ) : null}

            <dl className="path-list">
              <div className="path-row">
                <dt>
                  <HardDrive size={14} aria-hidden="true" />
                  数据目录
                </dt>
                <dd className="mono">{appInfo?.dataDir || '—'}</dd>
              </div>
              <div className="path-row">
                <dt>
                  <Database size={14} aria-hidden="true" />
                  事件目录
                </dt>
                <dd className="mono">{appInfo?.eventsDir || '—'}</dd>
              </div>
              <div className="path-row">
                <dt>
                  <FolderOpen size={14} aria-hidden="true" />
                  模型目录
                </dt>
                <dd className="mono">{appInfo?.modelsDir || '—'}</dd>
              </div>
            </dl>

            <ul className="privacy-bullets">
              <li>
                <Lock size={13} aria-hidden="true" />
                所有数据仅保存在本机，不接入云端、不上传视频或事件。
              </li>
              <li>
                <CloudOff size={13} aria-hidden="true" />
                不做人脸识别、不录音、不保留连续录像；只在事件触发时保存一帧快照。
              </li>
              <li>
                <ShieldCheck size={13} aria-hidden="true" />
                事件可由现场人员确认或标记误报；清空事件后记录与快照一并删除。
              </li>
            </ul>
          </section>

          <section className="card settings-card" aria-label="模型来源与许可">
            <header className="card-head">
              <div className="card-head-title">
                <span className="card-icon amber">
                  <Scale size={15} aria-hidden="true" />
                </span>
                <h2 className="card-title">模型来源与许可</h2>
              </div>
              {appInfo ? <span className="card-head-note">{appInfo.models.length} 个本地模型</span> : null}
            </header>

            {infoError ? (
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
            ) : !appInfo ? (
              <div className="list-loading">
                <Spinner size={18} />
                <span>正在读取应用信息…</span>
              </div>
            ) : (
              <div className="model-list">
                {appInfo.models.map((model) => {
                  const agpl = /agpl/i.test(model.license);
                  return (
                    <div key={model.file} className="model-card">
                      <div className="model-head">
                        <div className="model-name">
                          <span className="model-file-tag">
                            <Database size={13} aria-hidden="true" />
                            {model.name}
                          </span>
                          <code className="model-file">{model.file}</code>
                        </div>
                        <Badge tone={agpl ? 'amber' : 'neutral'} icon={Scale} title="许可证信息以模型来源说明为准">
                          {model.license}
                        </Badge>
                      </div>
                      <p className="model-desc">{model.description}</p>
                      <p className="model-source">来源：{model.source}</p>
                      {agpl ? (
                        <p className="model-warning">
                          <TriangleAlert size={13} aria-hidden="true" />
                          AGPL-3.0：正式商业分发前需评估商业授权，或替换为宽松许可模型 / 自训练模型。
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}

            <p className="rail-note">
              模型随应用本地打包，推理在本机 CPU 上完成，不联网、不上传画面。许可证与上游来源详见 README
              与模型说明；本项目用于技术验证，不构成对现场准确率的承诺。
            </p>
          </section>
        </div>

        <aside className="settings-rail">
          <section className="card about-card" aria-label="关于">
            <div className="about-brand">
              <div className="about-logo" aria-hidden="true">
                <ShieldCheck size={26} />
              </div>
              <div>
                <div className="about-name">{appInfo?.appName ?? APP_NAME}</div>
                <div className="about-sub">AutoRepair Guard · 汽修场地人员安全检测与提醒</div>
              </div>
            </div>
            <p className="about-desc">
              面向汽车维修车间、检测线/检测站的本地离线安全监测工具：识别未佩戴安全帽、未穿反光背心、疑似跌倒、作业区使用手机与禁区闯入，提供屏幕告警、提示音、中文语音、事件留证与人工复核。
            </p>
            <dl className="about-meta">
              <div>
                <dt>版本</dt>
                <dd className="num">v{version}</dd>
              </div>
              <div>
                <dt>运行模式</dt>
                <dd>{isDemo ? '浏览器演示（mock）' : appInfo?.isPackaged ? 'Electron 安装版（本机）' : 'Electron 开发运行（本机）'}</dd>
              </div>
              <div>
                <dt>平台</dt>
                <dd>{platformLabel(appInfo?.platform ?? (isDemo ? 'browser-demo' : '未知'))}</dd>
              </div>
              <div>
                <dt>数据策略</dt>
                <dd>本地存储 · 不上云</dd>
              </div>
            </dl>
            <div className="about-badges">
              <span className="about-badge">
                <Lock size={12} aria-hidden="true" />
                离线运行
              </span>
              <span className="about-badge">
                <ShieldCheck size={12} aria-hidden="true" />
                仅提醒与留证
              </span>
              <span className="about-badge">
                <CloudOff size={12} aria-hidden="true" />
                无人脸识别
              </span>
            </div>
          </section>

          <section className="card statement-card" aria-label="演示基线声明">
            <header className="card-head">
              <div className="card-head-title">
                <span className="card-icon amber">
                  <Info size={15} aria-hidden="true" />
                </span>
                <h2 className="card-title">演示基线声明</h2>
              </div>
            </header>
            <div className="statement-body">
              <p>
                <strong>无现场数据：</strong>本期使用公开模型与公开权重作为冷启动基线，未在汽修车间/检测线数据上训练与验证。
              </p>
              <p>
                <strong>不作准确率承诺：</strong>公开模型对反光背心样式、车下作业、逆光/遮挡等场景可能存在误报与漏报；所有阈值仅为初始经验值，需现场采集、标注与调优后重新评估。
              </p>
              <p>
                <strong>可见证据原则：</strong>遮挡、逆光、距离过远导致无法判定时，界面显示「无法判定」且不记为违规；系统只基于可见证据提示。
              </p>
              <p>
                <strong>演示模式：</strong>本页在无 Electron API 时使用合成画面与模拟事件，仅用于前端验证与展示，不代表真实检测效果。
              </p>
            </div>
          </section>

          <section className="card statement-card" aria-label="隐私与免责声明">
            <header className="card-head">
              <div className="card-head-title">
                <span className="card-icon red">
                  <FileText size={15} aria-hidden="true" />
                </span>
                <h2 className="card-title">隐私与免责声明</h2>
              </div>
            </header>
            <div className="statement-body">
              <ul className="statement-list">
                <li>不采集人脸身份、不做人脸识别、不录音、不保存连续录像；仅事件触发时保存一帧快照。</li>
                <li>数据保存在本机数据目录，不接入云端；作业现场应进行告知并取得必要知情同意。</li>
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
          </section>
        </aside>
      </div>
    </div>
  );
}
