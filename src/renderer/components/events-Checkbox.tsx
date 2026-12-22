// Lucian UX/UI Prompt #433 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#433
/**
 * Port of the checkbox from "Checkbox, radio and switch" (#433).
 * Kept: hidden native input for semantics/keyboard, square 8px-radius control,
 * check path drawn with stroke-dashoffset (.32s ease + .08s delay), spring bounce
 * on check (.5s cubic-bezier(.3,1.6,.5,1)), press scale .88, focus-visible ring.
 * Adapted: project ink/hi-vis tokens, 24px footprint for dense event rows + mixed state
 * (select-all) and a label slot. Radio/switch parts of #433 are not used here;
 * the project already ships its own switch.
 */
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export function EventsCheckbox({
  checked,
  indeterminate = false,
  onChange,
  label,
  children,
  disabled = false,
  className = '',
  inputTestId,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (next: boolean) => void;
  /** Accessible name; overrides children when provided. */
  label: string;
  children?: ReactNode;
  disabled?: boolean;
  className?: string;
  inputTestId?: string;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <label
      className={`ev-check ${checked ? 'is-checked' : ''} ${indeterminate ? 'is-mixed' : ''} ${className}`.trim()}
    >
      <input
        ref={inputRef}
        className="ev-check-input"
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        aria-checked={indeterminate ? 'mixed' : checked}
        data-testid={inputTestId}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="ev-check-box" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path className="ev-check-tick" d="m5.5 12.5 4 4 9-9.5" />
          <path className="ev-check-dash" d="M6 12h12" />
        </svg>
      </span>
      {children ? <span className="ev-check-label">{children}</span> : null}
    </label>
  );
}
