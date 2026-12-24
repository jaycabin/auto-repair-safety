import { useCallback, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { ListChecks, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import type { AuditRecord, AutoRepairApi, SecurityState } from '../../../shared/types';
import type { ToastKind } from '../../appTypes';
import { fmtAuditTime, friendlyError } from '../../lib/format';
import { Modal } from '../Modal';
import { PinInput } from '../PinInput';
import { InlineNotice, Spinner } from '../ui';

const ACTION_LABELS: Record<string, string> = {
  config_saved: '保存配置',
  config_updated: '更新配置',
  event_reviewed: '复核事件',
  events_reviewed: '复核事件',
  events_reviewed_batch: '批量复核',
  events_cleared: '清空事件',
  events_clear: '清空事件',
  backup_exported: '导出备份',
  backup_imported: '导入备份',
  retention_run: '执行清理',
  sample_added: '加入误报样本',
  samples_exported: '导出样本',
  samples_cleared: '清空样本',
  pin_set: '设置/修改 PIN',
  pin_cleared: '清除 PIN',
  unlock: '解锁管理',
  lock: '锁定管理',
  unlock_failed: '解锁失败',
  pin_set_failed: '设置 PIN 失败',
  pin_clear_failed: '清除 PIN 失败',
  notification_test: '测试通知',
  notification_test_failed: '测试通知失败',
  notification_sent: '通知已发送',
  notification_failed: '通知失败',
  annotated_video_exported: '导出标注视频',
};

type PinMode = 'set' | 'change' | 'clear' | null;

export function SecurityPanel({
  api,
  active,
  security,
  onSecurityChanged,
  notify,
}: {
  api: AutoRepairApi;
  active: boolean;
  security: SecurityState;
  onSecurityChanged: (state: SecurityState) => void;
  notify: (kind: ToastKind, message: string) => void;
}) {
  const [audit, setAudit] = useState<AuditRecord[]>([]);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [mode, setMode] = useState<PinMode>(null);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [actor, setActor] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadAudit = useCallback(async () => {
    setLoadingAudit(true);
    try {
      const list = await api.getAudit(30);
      setAudit(Array.isArray(list) ? list : []);
      setAuditError(null);
    } catch (err) {
      setAuditError(friendlyError(err, '读取操作记录失败'));
    } finally {
      setLoadingAudit(false);
    }
  }, [api]);

  useEffect(() => {
    if (active) void loadAudit();
  }, [active, loadAudit]);

  const openPin = (next: PinMode) => {
    setMode(next);
    setCurrentPin('');
    setNewPin('');
    setActor(security.actor || '');
    setError('');
    setBusy(false);
  };

  const closePin = () => {
    if (!busy) setMode(null);
  };

  const submitPin = async () => {
    if (!mode || busy) return;
    setError('');
    if (mode === 'clear') {
      if (currentPin.length < 4) {
        setError('输入当前 PIN');
        return;
      }
      setBusy(true);
      try {
        const result = await api.clearSecurityPin(currentPin);
        if (!result.ok) {
          setError(result.error || '清除 PIN 失败');
          return;
        }
        if (result.state) onSecurityChanged(result.state);
        notify('success', 'PIN 已清除。');
        setMode(null);
        await loadAudit();
      } catch (err) {
        setError(friendlyError(err, '清除 PIN 失败'));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (security.pinSet && currentPin.length < 4) {
      setError('输入当前 PIN');
      return;
    }
    if (!/^\d{4,8}$/.test(newPin)) {
      setError('新 PIN 需为 4–8 位数字');
      return;
    }
    setBusy(true);
    try {
      const result = await api.setSecurityPin(newPin, security.pinSet ? currentPin : undefined, actor.trim() || undefined);
      if (!result.ok) {
        setError(result.error || '保存 PIN 失败');
        return;
      }
      if (result.state) onSecurityChanged(result.state);
      notify('success', security.pinSet ? 'PIN 已更新。' : 'PIN 已设置。');
      setMode(null);
      await loadAudit();
    } catch (err) {
      setError(friendlyError(err, '保存 PIN 失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sheet reveal security-sheet" style={{ '--i': 4 } as CSSProperties} aria-label="管理锁定与操作记录">
      <header className="sheet-head">
        <h2>管理锁定</h2>
        <span className="sheet-head-note">
          {security.pinSet ? (security.unlocked ? '已解锁' : '已锁定') : '未设置 PIN'}
        </span>
      </header>

      <div className="security-status-row">
        <span className="setting-icon" aria-hidden="true">
          <ShieldCheck size={18} />
        </span>
        <div className="security-status-copy">
          <span className="security-actor">{security.actor || '本机操作员'}</span>
        </div>
        <div className="security-actions">
          {security.pinSet ? (
            <>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => openPin('change')}>
                修改 PIN
              </button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => openPin('clear')}>
                清除 PIN
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => openPin('set')}>
              设置 PIN
            </button>
          )}
        </div>
      </div>

      <div className="audit-block">
        <div className="audit-head">
          <h3>
            <ListChecks size={14} aria-hidden="true" />
            操作记录
          </h3>
          <button
            type="button"
            className="btn btn-xs btn-outline"
            onClick={() => void loadAudit()}
            disabled={loadingAudit}
            title="刷新操作记录"
          >
            {loadingAudit ? <Spinner size={13} /> : <RefreshCw size={13} aria-hidden="true" />}
            刷新
          </button>
        </div>
        {auditError ? (
          <InlineNotice tone="error">
            <strong>读取操作记录失败：</strong>
            {auditError}
          </InlineNotice>
        ) : audit.length === 0 ? (
          <div className="audit-empty">{loadingAudit ? '正在读取操作记录…' : '暂无操作记录'}</div>
        ) : (
          <ul className="audit-list">
            {audit.map((record) => (
              <li key={record.id} className="audit-row">
                <time className="audit-time">{fmtAuditTime(record.at)}</time>
                <span className="audit-actor">{record.actor}</span>
                <span className="audit-action">{ACTION_LABELS[record.action] ?? record.action}</span>
                {record.detail ? <span className="audit-detail">{record.detail}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal
        open={mode !== null}
        title={mode === 'clear' ? '清除 PIN' : mode === 'change' ? '修改 PIN' : '设置 PIN'}
        onClose={closePin}
        busy={busy}
        width={430}
        testId="security-pin-dialog"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={closePin} disabled={busy}>
              取消
            </button>
            <button
              type="button"
              className={`btn ${mode === 'clear' ? 'btn-danger' : 'btn-primary'}`}
              onClick={() => void submitPin()}
              disabled={busy}
            >
              {busy ? <Spinner size={14} /> : mode === 'clear' ? <Trash2 size={14} aria-hidden="true" /> : null}
              {mode === 'clear' ? '清除' : '保存'}
            </button>
          </>
        }
      >
        <div className="ds-form">
          {mode !== 'set' ? (
            <label className="ds-form-row">
              <span className="ds-form-label">当前 PIN</span>
              <input
                className="input"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={currentPin}
                onChange={(event) => {
                  setCurrentPin(event.target.value.replace(/\D/g, '').slice(0, 8));
                  setError('');
                }}
                aria-label="当前 PIN"
              />
            </label>
          ) : null}
          {mode !== 'clear' ? (
            <>
              <div className="ds-form-row">
                <span className="ds-form-label">新 PIN（4–8 位）</span>
                <div className="ds-pin-wrap">
                  <PinInput
                    value={newPin}
                    onChange={(next) => {
                      setNewPin(next);
                      setError('');
                    }}
                    invalid={!!error}
                    disabled={busy}
                    label="新 PIN"
                  />
                </div>
              </div>
              <label className="ds-form-row">
                <span className="ds-form-label">操作员</span>
                <input
                  className="input"
                  type="text"
                  maxLength={40}
                  value={actor}
                  onChange={(event) => setActor(event.target.value)}
                  placeholder="操作员"
                  aria-label="操作员"
                />
              </label>
            </>
          ) : null}
          {error ? (
            <p className="ds-form-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </Modal>
    </section>
  );
}
