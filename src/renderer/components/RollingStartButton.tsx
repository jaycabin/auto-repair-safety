/* Lucian UX/UI Prompt #009 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#009 */
import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { LoaderCircle } from 'lucide-react';

function RollingLabel({ text }: { text: string }) {
  return (
    <>
      {Array.from(text).map((char, index) => {
        const glyph = char === ' ' ? '\u00a0' : char;
        return (
          <span key={`${char}-${index}`} data-c={glyph} style={{ '--i': index } as CSSProperties}>
            {glyph}
          </span>
        );
      })}
    </>
  );
}

export interface RollingStartButtonProps {
  running: boolean;
  starting: boolean;
  disabled: boolean;
  title: string;
  onClick: () => void;
}

/**
 * Port of Lucian #009 Rolling label button, adapted to the monitor start/stop toggle:
 * the two faces are 开始监测 / 停止监测, is-on follows the real monitor state, and the
 * fill, character roll and arrow swap keep the element's timings and curves.
 */
export function RollingStartButton({
  running,
  starting,
  disabled,
  title,
  onClick,
}: RollingStartButtonProps) {
  const spoken = starting ? '正在启动监测' : running ? '停止监测' : '开始监测';
  const buttonRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const wasStarting = useRef(starting);

  // A disabled busy button drops focus in Chromium; return it once the monitor is up so
  // Enter/Space can toggle monitoring again without tabbing back from the top of the page.
  useEffect(() => {
    if (wasStarting.current && !starting && restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body) buttonRef.current?.focus();
    } else if (!starting) {
      restoreFocus.current = false;
    }
    wasStarting.current = starting;
  }, [starting]);

  const handleClick = () => {
    restoreFocus.current = document.activeElement === buttonRef.current;
    onClick();
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      data-testid="start-monitor"
      className={`lx-start ${running ? 'is-on' : ''} ${starting ? 'is-busy' : ''}`.trim()}
      aria-pressed={running}
      aria-busy={starting}
      title={title}
      onClick={handleClick}
      disabled={disabled}
    >
      <span className="lx-start-fill" aria-hidden="true" />
      <span className="lx-start-word" aria-hidden="true">
        <span className="lx-start-face">
          <RollingLabel text="开始监测" />
        </span>
        <span className="lx-start-face">
          <RollingLabel text="停止监测" />
        </span>
      </span>
      <span className="lx-start-sr">{spoken}</span>
      <span className="lx-start-orb" aria-hidden="true">
        {starting ? (
          <LoaderCircle size={22} className="spin" />
        ) : (
          <>
            <svg className="lx-start-arrow" viewBox="0 0 24 24">
              <path d="M7 17L17 7M9 7h8v8" />
            </svg>
            <svg className="lx-start-arrow" viewBox="0 0 24 24">
              <path d="M7 17L17 7M9 7h8v8" />
            </svg>
          </>
        )}
      </span>
    </button>
  );
}
