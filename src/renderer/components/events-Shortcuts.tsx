import { useEffect, useId, useRef } from 'react';
import { Keyboard, X } from 'lucide-react';

const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ['J'], label: '下一条' },
  { keys: ['K'], label: '上一条' },
  { keys: ['C'], label: '确认事件' },
  { keys: ['F'], label: '标记误报' },
  { keys: ['/'], label: '搜索' },
  { keys: ['?'], label: '快捷键' },
  { keys: ['Esc'], label: '取消选择 / 关闭' },
];

/**
 * 事件页快捷键说明：非模态 popover。打开后聚焦面板；Esc 或关闭按钮返回触发按钮；
 * 点击外部关闭。打开期间由父级全局快捷键处理逻辑让位，避免 C/F 误触。
 */
export function EventsShortcuts({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();
  const titleId = useId();
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      const frame = window.requestAnimationFrame(() => {
        panelRef.current?.focus({ preventScroll: true });
      });
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onOpenChange(false);
        }
      };
      const onPointerDown = (event: PointerEvent) => {
        if (!(event.target instanceof Node) || !wrapRef.current?.contains(event.target)) {
          onOpenChange(false);
        }
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('pointerdown', onPointerDown, true);
      return () => {
        window.cancelAnimationFrame(frame);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('pointerdown', onPointerDown, true);
      };
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const active = document.activeElement;
      if (!active || active === document.body || panelRef.current?.contains(active)) {
        triggerRef.current?.focus({ preventScroll: true });
      }
    }
    return undefined;
  }, [open, onOpenChange]);

  return (
    <div className="events-keys" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn-ghost btn-sm events-keys-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => onOpenChange(!open)}
        data-testid="shortcuts-trigger"
      >
        <Keyboard size={15} aria-hidden="true" />
        快捷键
      </button>
      <div
        ref={panelRef}
        id={panelId}
        className="ev-keys-panel"
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        tabIndex={-1}
        hidden={!open}
        data-testid="shortcuts-panel"
      >
        <div className="ev-keys-head">
          <h2 id={titleId} className="ev-keys-title">
            快捷键
          </h2>
          <button
            type="button"
            className="icon-plain"
            onClick={() => onOpenChange(false)}
            aria-label="关闭快捷键"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
        <ul className="ev-keys-list">
          {SHORTCUTS.map((item) => (
            <li key={item.label} className="ev-keys-row">
              <span className="ev-keys-keys">
                {item.keys.map((key) => (
                  <kbd key={key} className="ev-kbd">
                    {key}
                  </kbd>
                ))}
              </span>
              <span className="ev-keys-label">{item.label}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
