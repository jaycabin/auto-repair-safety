// Lucian UX/UI Prompt #470 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#470
/**
 * Port of the "Undo button" (#470) countdown pill for the last review action.
 * Kept: ink pill, ring that shrinks over 5s with a countdown number, pill rise
 * (translateY(22px) scale(.86) → none, 0.55s spring; opacity .25s), hover/focus
 * scaling (1.04 / .94), arrow rotation on hover (0.5s spring), timer paused while
 * hovered, hidden live status for screen readers; CSS handles reduced motion.
 * Adapted: used for batch/single review undo instead of file deletion; timer also
 * pauses while a request is in flight or keyboard focus is inside the pill so a
 * focused Undo button never disappears under the user.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Undo2 } from 'lucide-react';

const DEFAULT_DURATION_MS = 5000;
const RADIUS = 10;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function EventsUndoBar({
  label,
  busy = false,
  onUndo,
  onExpire,
  focusOnMount = false,
  durationMs = DEFAULT_DURATION_MS,
  testId = 'events-undo',
}: {
  label: string;
  busy?: boolean;
  onUndo: () => void;
  onExpire: () => void;
  focusOnMount?: boolean;
  durationMs?: number;
  testId?: string;
}) {
  const [remaining, setRemaining] = useState(durationMs);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const remainingRef = useRef(durationMs);
  const pausedRef = useRef(false);
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;
  const expiredRef = useRef(false);

  pausedRef.current = busy || hovered || focused;

  useEffect(() => {
    if (focusOnMount) {
      const frame = window.requestAnimationFrame(() => {
        buttonRef.current?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(frame);
    }
    return undefined;
  }, [focusOnMount]);

  useEffect(() => {
    // Reduced motion only clamps CSS transitions/animations; the undo window still
    // counts down so the control behaves predictably for everyone.
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.min(100, Math.max(0, now - last));
      last = now;
      if (!pausedRef.current && !expiredRef.current) {
        const next = Math.max(0, remainingRef.current - elapsed);
        remainingRef.current = next;
        setRemaining(next);
        if (next <= 0) {
          expiredRef.current = true;
          onExpireRef.current();
          return;
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [durationMs]);

  const handleUndo = useCallback(() => {
    if (busy || expiredRef.current) return;
    onUndo();
  }, [busy, onUndo]);

  const fraction = Math.max(0, Math.min(1, remaining / durationMs));
  const seconds = Math.max(1, Math.ceil(remaining / 1000));

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="ev-undo"
        data-testid={testId}
        onClick={handleUndo}
        disabled={busy}
        aria-label={`${label}，撤销`}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      >
        <span className="ev-undo-ring" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <circle className="ev-undo-ring-bg" cx="12" cy="12" r={RADIUS} />
            <circle
              className="ev-undo-ring-fg"
              cx="12"
              cy="12"
              r={RADIUS}
              style={{ strokeDasharray: `${(CIRCUMFERENCE * fraction).toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}` }}
            />
          </svg>
          <b>{busy ? '…' : seconds}</b>
        </span>
        <span className="ev-undo-label">{label}</span>
        <span className="ev-undo-action">
          撤销
          <Undo2 size={15} aria-hidden="true" />
        </span>
      </button>
      <span className="visually-hidden" role="status" aria-live="polite">
        {`${label}，${Math.round(durationMs / 1000)} 秒内可撤销`}
      </span>
    </>
  );
}
