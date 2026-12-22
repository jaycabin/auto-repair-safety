import { Camera, Check, Clock, Flag, LoaderCircle, TriangleAlert, X } from 'lucide-react';
import type { EventRecord } from '../../shared/types';
import { SEVERITY_LABEL, eventMessage, eventTitle, formatClock, ruleMeta } from '../lib/format';
import { RULE_ICON } from './ui';

export function AlertBanner({
  event,
  queueLength,
  busyAction,
  onConfirm,
  onFalsePositive,
  onClose,
}: {
  event: EventRecord;
  queueLength: number;
  busyAction: 'confirm' | 'false_positive' | null;
  onConfirm: () => void;
  onFalsePositive: () => void;
  onClose: () => void;
}) {
  const meta = ruleMeta(event.type);
  const RuleIcon = RULE_ICON[event.type] ?? TriangleAlert;
  const busy = busyAction !== null;

  return (
    <div
      className={`alert-banner alert-${event.severity}`}
      role="alert"
      aria-live="assertive"
      data-testid="alert-banner"
    >
      <div className="alert-inner">
        <div className="alert-icon" aria-hidden="true">
          <RuleIcon size={21} strokeWidth={1.9} />
        </div>

        <div className="alert-content">
          <div className="alert-kicker">
            <span className="alert-severity">{SEVERITY_LABEL[event.severity] ?? event.severity}</span>
            <span className="alert-meta">
              <span>
                <Camera size={12} aria-hidden="true" />
                {event.cameraName || event.cameraId}
              </span>
              <span>
                <Clock size={12} aria-hidden="true" />
                {formatClock(event.triggeredAt)}
              </span>
              <span>规则：{meta.label}</span>
            </span>
            {queueLength > 1 ? (
              <span className="alert-more">另有 {queueLength - 1} 条待处理告警</span>
            ) : null}
          </div>
          <div className="alert-line">
            <span className="alert-title">{eventTitle(event)}</span>
            <span className="alert-message">{eventMessage(event)}</span>
          </div>
        </div>

        <div className="alert-actions">
          <button
            type="button"
            className="btn alert-confirm"
            onClick={onConfirm}
            disabled={busy}
            title="确认为真实事件并关闭告警"
          >
            {busyAction === 'confirm' ? (
              <LoaderCircle size={14} className="spin" aria-hidden="true" />
            ) : (
              <Check size={14} aria-hidden="true" />
            )}
            确认事件
          </button>
          <button
            type="button"
            className="btn alert-flag"
            onClick={onFalsePositive}
            disabled={busy}
            title="标记为误报并关闭告警"
          >
            {busyAction === 'false_positive' ? (
              <LoaderCircle size={14} className="spin" aria-hidden="true" />
            ) : (
              <Flag size={14} aria-hidden="true" />
            )}
            标记误报
          </button>
          <button
            type="button"
            className="btn btn-icon alert-close"
            onClick={onClose}
            disabled={busy}
            aria-label="关闭告警"
            title="关闭告警（不改变复核状态）"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
