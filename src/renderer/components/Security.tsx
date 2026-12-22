import { useEffect, useState } from 'react';
import { Check, LockKeyhole, LoaderCircle } from 'lucide-react';
import type { AutoRepairApi, SecurityState } from '../../shared/types';
import { Modal } from './Modal';
import { PinInput } from './PinInput';

export function UnlockDialog({
  open,
  api,
  actorHint,
  onResolved,
}: {
  open: boolean;
  api: AutoRepairApi;
  actorHint?: string;
  onResolved: (state: SecurityState | null) => void;
}) {
  const [pin, setPin] = useState('');
  const [actor, setActor] = useState(actorHint ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPin('');
    setError('');
    setBusy(false);
    setActor(actorHint ?? '');
  }, [open, actorHint]);

  const submit = async (value = pin) => {
    if (busy) return;
    if (value.length < 4) {
      setError('输入 4–8 位 PIN');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await api.unlockSecurity(value, actor.trim() || undefined);
      if (!result.ok || !result.state) {
        setError(result.error || 'PIN 不正确');
        setPin('');
        setBusy(false);
        return;
      }
      setBusy(false);
      onResolved(result.state);
    } catch (err) {
      setError(err instanceof Error ? err.message : '解锁失败');
      setPin('');
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="解锁管理"
      onClose={() => {
        if (!busy) onResolved(null);
      }}
      busy={busy}
      width={420}
      testId="unlock-dialog"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={() => onResolved(null)} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void submit()}
            disabled={busy || pin.length < 4}
          >
            {busy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}
            解锁
          </button>
        </>
      }
    >
      <div className="ds-pin-wrap">
        <PinInput
          value={pin}
          onChange={(next) => {
            setPin(next);
            if (error) setError('');
          }}
          onComplete={(value) => void submit(value)}
          invalid={!!error}
          disabled={busy}
          autoFocus
          label="管理 PIN"
        />
        <label className="ds-pin-actor">
          <input
            className="input"
            type="text"
            value={actor}
            onChange={(event) => setActor(event.target.value)}
            placeholder="操作员"
            aria-label="操作员"
            maxLength={40}
            disabled={busy}
          />
        </label>
        {error ? (
          <p className="ds-form-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

export function ManagementLock({ onUnlock, actor }: { onUnlock: () => void; actor?: string }) {
  return (
    <div className="management-lock" role="status">
      <span className="management-lock-icon" aria-hidden="true">
        <LockKeyhole size={26} />
      </span>
      <h2>管理已锁定</h2>
      {actor ? <p className="management-lock-actor">{actor}</p> : null}
      <button type="button" className="btn btn-primary" onClick={onUnlock}>
        <LockKeyhole size={15} aria-hidden="true" />
        解锁管理
      </button>
    </div>
  );
}
