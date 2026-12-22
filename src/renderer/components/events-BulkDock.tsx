// Lucian UX/UI Prompt #178 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#178
/**
 * Port of the "Bulk selection dock" (#178) for batch review.
 * Kept: dark ink dock with the selected count, light action buttons inside it,
 * 9px button radius, 38px button height, 0.2s background/color and 0.3s transform
 * transitions, pressed translateY(1px), and the dock's 0.35s rise/opacity reveal.
 * Adapted: two review actions (confirm / false positive) + cancel, fixed at the
 * bottom of the viewport so it stays reachable while the queue scrolls; the
 * archive undo from #178 lives in the separate #470 undo pill.
 */
import { Check, Flag, LoaderCircle, X } from 'lucide-react';

export type BulkReviewStatus = 'confirmed' | 'false_positive';

export function EventsBulkDock({
  count,
  busy,
  onConfirm,
  onFalsePositive,
  onClear,
}: {
  count: number;
  busy: BulkReviewStatus | null;
  onConfirm: () => void;
  onFalsePositive: () => void;
  onClear: () => void;
}) {
  const disabled = busy !== null;
  return (
    <div className="ev-bulk-dock" role="region" aria-label="批量复核" data-testid="events-bulk-dock">
      <span className="ev-bulk-count" aria-live="polite">
        已选 <b>{count}</b> 条
      </span>
      <span className="ev-bulk-actions">
        <button
          type="button"
          className="ev-bulk-btn is-primary"
          onClick={onConfirm}
          disabled={disabled}
          data-testid="bulk-confirm"
        >
          {busy === 'confirmed' ? (
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
          ) : (
            <Check size={14} aria-hidden="true" />
          )}
          确认
        </button>
        <button
          type="button"
          className="ev-bulk-btn"
          onClick={onFalsePositive}
          disabled={disabled}
          data-testid="bulk-false-positive"
        >
          {busy === 'false_positive' ? (
            <LoaderCircle size={14} className="spin" aria-hidden="true" />
          ) : (
            <Flag size={14} aria-hidden="true" />
          )}
          误报
        </button>
        <button
          type="button"
          className="ev-bulk-btn is-quiet"
          onClick={onClear}
          disabled={disabled}
          aria-label="取消选择"
          data-testid="bulk-clear"
        >
          <X size={14} aria-hidden="true" />
          取消
        </button>
      </span>
    </div>
  );
}
