import { useEffect, useId, useRef } from 'react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { LoaderCircle, X } from 'lucide-react';

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

/**
 * Focus-managed modal built on the app's existing modal surface.
 * Closes on Escape/backdrop, traps Tab, restores focus and locks page scroll.
 */
export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  width = 560,
  busy = false,
  testId,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  busy?: boolean;
  testId?: string;
}) {
  const titleId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  // 回调与 busy 放进 ref，避免父组件每次输入重渲染导致 focus effect 重跑、
  // 把焦点从正在输入的 PIN/Webhook 输入框抢回首按钮。
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const card = cardRef.current;
    const focusables = (): HTMLElement[] =>
      card ? Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE)) : [];
    const raf = window.requestAnimationFrame(() => {
      const target =
        card?.querySelector<HTMLElement>('[data-autofocus]') ??
        focusables().find((element) => !element.hasAttribute('disabled')) ??
        card;
      target?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      // 输入法选词时的 Enter/Esc 由 IME 消费，不能误关弹窗。
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape' && !busyRef.current) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const list = focusables();
      if (!list.length) {
        event.preventDefault();
        card?.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !card?.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previous?.focus?.();
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="modal-backdrop ds-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={cardRef}
        className="modal-card ds-modal-card"
        style={{ width: `min(${width}px, 100%)` }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={testId}
      >
        <header className="ds-modal-head">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="ds-modal-close"
            onClick={onClose}
            disabled={busy}
            aria-label="关闭"
            title="关闭"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="ds-modal-body">{children}</div>
        {footer ? <footer className="ds-modal-actions">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}

export function ModalBusyButton({
  busy,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button {...rest} disabled={rest.disabled || busy}>
      {busy ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}
