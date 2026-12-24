import { useCallback, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { Archive, Download, FolderOpen, HardDrive, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import type { AppConfig, AppInfo, AutoRepairApi, SampleSummary, StorageInfo } from '../../../shared/types';
import type { ToastKind } from '../../appTypes';
import { ConfirmDialog } from '../ConfirmDialog';
import { InlineNotice, Spinner } from '../ui';
import { formatBytes, formatShortDateTime, friendlyError } from '../../lib/format';

/* ------------------------------------------------------------------ */
/* 留存与备份                                                          */
/* ------------------------------------------------------------------ */

export function StoragePanel({
  api,
  active,
  isDemo,
  config,
  appInfo,
  saveConfig,
  notify,
  onDataChanged,
}: {
  api: AutoRepairApi;
  active: boolean;
  isDemo: boolean;
  config: AppConfig;
  appInfo: AppInfo | null;
  saveConfig: (next: AppConfig) => Promise<AppConfig>;
  notify: (kind: ToastKind, message: string) => void;
  onDataChanged: () => Promise<void> | void;
}) {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<'cleanup' | 'export' | 'import' | null>(null);
  const [confirm, setConfirm] = useState<'cleanup' | 'import' | null>(null);
  const [daysDraft, setDaysDraft] = useState(String(config.retention.days));
  const [limitDraft, setLimitDraft] = useState(String(config.retention.maxStorageMb));
  const [openingDir, setOpeningDir] = useState(false);

  useEffect(() => {
    setDaysDraft(String(config.retention.days));
    setLimitDraft(String(config.retention.maxStorageMb));
  }, [config.retention.days, config.retention.maxStorageMb]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await api.getStorageInfo();
      setInfo(next);
      setError(null);
    } catch (err) {
      setError(friendlyError(err, '读取存储信息失败'));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const saveRetention = async (patch: Partial<AppConfig['retention']>) => {
    setSaving(true);
    try {
      await saveConfig({ ...config, retention: { ...config.retention, ...patch } });
      await load();
    } catch (err) {
      notify('error', `保存设置失败：${friendlyError(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const commitDays = () => {
    const value = Math.round(Number(daysDraft));
    if (!Number.isFinite(value) || value < 1 || value > 3650) {
      setDaysDraft(String(config.retention.days));
      return;
    }
    if (value !== config.retention.days) void saveRetention({ days: value });
  };

  const commitLimit = () => {
    const value = Math.round(Number(limitDraft));
    if (!Number.isFinite(value) || value < 128 || value > 102400) {
      setLimitDraft(String(config.retention.maxStorageMb));
      return;
    }
    if (value !== config.retention.maxStorageMb) void saveRetention({ maxStorageMb: value });
  };

  const confirmAction = async () => {
    if (!confirm || busy) return;
    const action = confirm;
    setConfirm(null);
    setBusy(action);
    try {
      if (action === 'cleanup') {
        const result = await api.runRetention();
        notify(
          result.removedEvents + result.removedSnapshots + result.removedClips > 0
            ? 'success'
            : 'info',
          result.removedEvents + result.removedSnapshots + result.removedClips > 0
            ? `已清理 ${result.removedEvents} 条事件，释放 ${formatBytes(result.freedBytes)}。`
            : '没有可清理的旧数据。',
        );
        await load();
        await onDataChanged();
      } else {
        const result = await api.importBackup();
        if (result.imported) {
          notify('success', `已导入 ${result.eventsCount ?? 0} 条事件。`);
          await onDataChanged();
        } else if (!result.canceled) {
          notify('error', `导入失败：${result.error || '未知错误'}`);
        }
      }
    } catch (err) {
      notify('error', `${action === 'cleanup' ? '清理' : '导入'}失败：${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const exportBackup = async () => {
    if (busy) return;
    setBusy('export');
    try {
      const result = await api.exportBackup();
      if (result.saved) notify('success', `已导出备份${result.bytes ? `（${formatBytes(result.bytes)}）` : ''}。`);
      else if (!result.canceled) notify('error', `导出失败：${result.error || '未知错误'}`);
    } catch (err) {
      notify('error', `导出失败：${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const openDir = async () => {
    if (isDemo) {
      notify('info', '演示模式没有本地数据目录。');
      return;
    }
    setOpeningDir(true);
    try {
      await api.openDataDir();
    } catch (err) {
      notify('error', `打开数据目录失败：${friendlyError(err)}`);
    } finally {
      setOpeningDir(false);
    }
  };

  const retention = config.retention;

  return (
    <section className="sheet reveal storage-sheet" style={{ '--i': 2 } as CSSProperties} aria-label="留存与备份">
      <header className="sheet-head">
        <h2>留存与备份</h2>
        <button
          type="button"
          className="btn btn-sm btn-outline"
          onClick={() => void load()}
          disabled={loading}
          aria-label="刷新存储信息"
          title="刷新存储信息"
        >
          {loading ? <Spinner size={14} /> : <RefreshCw size={14} aria-hidden="true" />}
          刷新
        </button>
      </header>

      {error ? (
        <div className="sheet-pad">
          <InlineNotice
            tone="error"
            action={
              <button type="button" className="btn btn-xs btn-outline" onClick={() => void load()}>
                重试
              </button>
            }
          >
            <strong>读取存储信息失败：</strong>
            {error}
          </InlineNotice>
        </div>
      ) : (
        <div className="storage-stats" aria-label="本地存储用量">
          <div>
            <span>事件</span>
            <strong className="num">{info?.events ?? '—'}</strong>
          </div>
          <div>
            <span>快照</span>
            <strong className="num">{info ? formatBytes(info.snapshotsBytes) : '—'}</strong>
          </div>
          <div>
            <span>短视频</span>
            <strong className="num">{info ? formatBytes(info.clipsBytes) : '—'}</strong>
          </div>
          <div>
            <span>样本</span>
            <strong className="num">{info ? formatBytes(info.samplesBytes) : '—'}</strong>
          </div>
          <div>
            <span>总占用</span>
            <strong className="num">{info ? formatBytes(info.totalBytes) : '—'}</strong>
          </div>
        </div>
      )}

      <div className="setting-extra retention-settings">
        <div className="setting-inline">
          <span className="setting-field-label">自动清理</span>
          <ToggleSafe
            checked={retention.enabled}
            onChange={(next) => void saveRetention({ enabled: next })}
            label={`自动清理：${retention.enabled ? '已开启' : '已关闭'}`}
            busy={saving}
          />
        </div>
        <div className="setting-field-pair">
          <label className="setting-field">
            <span className="setting-field-label">保留天数</span>
            <span className="unit-input">
              <input
                type="number"
                className="input"
                min={1}
                max={3650}
                value={daysDraft}
                onChange={(event) => setDaysDraft(event.target.value)}
                onBlur={commitDays}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === 'Enter') commitDays();
                }}
                aria-label="保留天数"
              />
              <span className="unit">天</span>
            </span>
          </label>
          <label className="setting-field">
            <span className="setting-field-label">存储上限</span>
            <span className="unit-input">
              <input
                type="number"
                className="input"
                min={128}
                max={102400}
                step={128}
                value={limitDraft}
                onChange={(event) => setLimitDraft(event.target.value)}
                onBlur={commitLimit}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === 'Enter') commitLimit();
                }}
                aria-label="存储上限（MB）"
              />
              <span className="unit">MB</span>
            </span>
          </label>
        </div>
      </div>

      <div className="storage-actions">
        <button
          type="button"
          className="btn btn-sm btn-outline"
          onClick={() => setConfirm('cleanup')}
          disabled={busy !== null}
          title="按当前保留天数与容量上限清理旧数据"
        >
          {busy === 'cleanup' ? <Spinner size={14} /> : <Trash2 size={14} aria-hidden="true" />}
          立即清理
        </button>
        <button
          type="button"
          className="btn btn-sm btn-outline"
          onClick={() => void exportBackup()}
          disabled={busy !== null}
        >
          {busy === 'export' ? <Spinner size={14} /> : <Download size={14} aria-hidden="true" />}
          导出备份
        </button>
        <button
          type="button"
          className="btn btn-sm btn-outline"
          onClick={() => setConfirm('import')}
          disabled={busy !== null}
        >
          {busy === 'import' ? <Spinner size={14} /> : <Archive size={14} aria-hidden="true" />}
          导入备份
        </button>
      </div>

      {!isDemo ? (
        <div className="storage-paths">
          <div className="storage-path-row">
            <span>
              <HardDrive size={13} aria-hidden="true" />
              数据目录
            </span>
            <code>{appInfo?.dataDir || '—'}</code>
          </div>
          <div className="storage-path-row">
            <span>
              <FolderOpen size={13} aria-hidden="true" />
              事件目录
            </span>
            <code>{appInfo?.eventsDir || '—'}</code>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-outline storage-open"
            onClick={() => void openDir()}
            disabled={openingDir}
          >
            {openingDir ? <Spinner size={14} /> : <FolderOpen size={14} aria-hidden="true" />}
            打开数据目录
          </button>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirm === 'cleanup'}
        title="立即清理旧数据"
        description={
          <>
            将按保留 <strong>{retention.days} 天</strong>、总量上限 <strong>{retention.maxStorageMb} MB</strong> 清理旧事件、快照与短视频。
          </>
        }
        confirmLabel="清理"
        busy={busy === 'cleanup'}
        onConfirm={() => void confirmAction()}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'import'}
        title="导入备份"
        description="导入将替换当前配置、事件、快照与短视频。"
        confirmLabel="导入"
        tone="primary"
        busy={busy === 'import'}
        onConfirm={() => void confirmAction()}
        onCancel={() => setConfirm(null)}
      />
    </section>
  );
}

function ToggleSafe(props: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      title={props.label}
      className={`toggle toggle-sm ${props.checked ? 'is-on' : ''}`}
      disabled={props.busy}
      onClick={() => props.onChange(!props.checked)}
    >
      <span className="toggle-knob" />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* 误报样本库                                                          */
/* ------------------------------------------------------------------ */

export function SamplesPanel({
  api,
  active,
  notify,
}: {
  api: AutoRepairApi;
  active: boolean;
  notify: (kind: ToastKind, message: string) => void;
}) {
  const [summary, setSummary] = useState<SampleSummary | null>(null);
  const [busy, setBusy] = useState<'export' | 'clear' | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const load = useCallback(async () => {
    try {
      setSummary(await api.getSampleSummary());
    } catch (err) {
      notify('error', `读取样本库失败：${friendlyError(err)}`);
    }
  }, [api, notify]);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const doExport = async () => {
    if (busy) return;
    setBusy('export');
    try {
      const result = await api.exportMisreportSamples();
      if (result.saved) notify('success', '已导出误报样本包。');
      else if (!result.canceled) notify('error', `导出失败：${result.error || '未知错误'}`);
    } catch (err) {
      notify('error', `导出失败：${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const doClear = async () => {
    if (busy) return;
    setConfirmClear(false);
    setBusy('clear');
    try {
      const result = await api.clearMisreportSamples();
      notify('success', `已清空 ${result.removed} 条样本。`);
      await load();
    } catch (err) {
      notify('error', `清空样本失败：${friendlyError(err)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="sheet reveal samples-sheet" style={{ '--i': 3 } as CSSProperties} aria-label="误报样本库">
      <header className="sheet-head">
        <h2>误报样本库</h2>
        <span className="sheet-head-note">
          {summary ? `${summary.count} 条 · ${formatBytes(summary.bytes)}` : '—'}
        </span>
      </header>
      <div className="samples-body">
        {summary?.lastAt ? (
          <div className="samples-meta">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>最近采样</span>
            <strong>{formatShortDateTime(summary.lastAt)}</strong>
          </div>
        ) : (
          <div className="samples-meta">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>暂无样本</span>
          </div>
        )}
        <div className="samples-actions">
          <button
            type="button"
            className="btn btn-sm btn-outline"
            onClick={() => void doExport()}
            disabled={busy !== null || !summary?.count}
          >
            {busy === 'export' ? <Spinner size={14} /> : <Download size={14} aria-hidden="true" />}
            导出样本包
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            onClick={() => setConfirmClear(true)}
            disabled={busy !== null || !summary?.count}
          >
            {busy === 'clear' ? <Spinner size={14} /> : <Trash2 size={14} aria-hidden="true" />}
            清空样本
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={confirmClear}
        title="清空误报样本"
        description="将删除本机样本库中的全部样本，不影响事件库。"
        confirmLabel="清空"
        busy={busy === 'clear'}
        onConfirm={() => void doClear()}
        onCancel={() => setConfirmClear(false)}
      />
    </section>
  );
}
