// Lucian UX/UI Prompt #026 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#026
// Ported from the 6-digit code input: digit pop-in, cursor cell, and error shake.
// Adapted to the app's local PIN (6 digits, React state, mapped ink/hi-vis tokens).
import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';

const PIN_LENGTH = 6;

export function PinInput({
  value,
  onChange,
  onComplete,
  invalid = false,
  disabled = false,
  label = '管理 PIN',
  autoFocus = false,
}: {
  value: string;
  onChange: (next: string) => void;
  onComplete?: (value: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  label?: string;
  autoFocus?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const completeRef = useRef(onComplete);
  completeRef.current = onComplete;

  useEffect(() => {
    if (!autoFocus) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
  }, [autoFocus]);

  useEffect(() => {
    if (!invalid) return;
    inputRef.current?.focus();
  }, [invalid]);

  const digits = value.replace(/\D/g, '').slice(0, PIN_LENGTH);
  const cursor = Math.min(digits.length, PIN_LENGTH - 1);

  return (
    <div
      className={`ux u026 lx-pin ${invalid ? 'is-bad' : ''} ${disabled ? 'is-disabled' : ''}`.trim()}
      data-testid="pin-input"
    >
      <div className="u026-row" onMouseDown={() => inputRef.current?.focus()}>
        {Array.from({ length: PIN_LENGTH }, (_, index) => {
          const digit = digits[index] ?? '';
          return (
            <span
              key={index}
              className={`u026-c ${digit ? 'has' : ''} ${index === cursor && !disabled ? 'cur' : ''}`}
              style={{ '--i': index } as CSSProperties}
              aria-hidden="true"
            >
              {digit ? <span key={`${digit}-${value.length}`}>{digit}</span> : null}
            </span>
          );
        })}
        <input
          ref={inputRef}
          className="u026-real"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          pattern="[0-9]*"
          maxLength={PIN_LENGTH}
          value={digits}
          disabled={disabled}
          aria-label={label}
          aria-invalid={invalid}
          onChange={(event) => {
            const next = event.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH);
            onChange(next);
            if (next.length === PIN_LENGTH) completeRef.current?.(next);
          }}
        />
      </div>
    </div>
  );
}
