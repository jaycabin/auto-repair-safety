// Lucian UX/UI Prompt #026 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#026
// Ported from the 6-digit code input: digit pop-in, cursor cell, and error shake.
// Adapted to the app's local PIN (backend allows 4–8 digits) and ink/hi-vis tokens.
import { useEffect, useRef } from 'react';
import type { CSSProperties } from 'react';

const PIN_MAX_LENGTH = 8;
const PIN_MIN_LENGTH = 4;

export function PinInput({
  value,
  onChange,
  onSubmit,
  invalid = false,
  disabled = false,
  label = '管理 PIN',
  autoFocus = false,
}: {
  value: string;
  onChange: (next: string) => void;
  /** Enter 提交；7–8 位 PIN 无法用固定长度自动提交，因此由用户确认。 */
  onSubmit?: (value: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  label?: string;
  autoFocus?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;

  useEffect(() => {
    if (!autoFocus) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
  }, [autoFocus]);

  useEffect(() => {
    if (!invalid) return;
    inputRef.current?.focus();
  }, [invalid]);

  const digits = value.replace(/\D/g, '').slice(0, PIN_MAX_LENGTH);
  const cursor = Math.min(digits.length, PIN_MAX_LENGTH - 1);

  return (
    <div
      className={`ux u026 lx-pin lx-pin--eight ${invalid ? 'is-bad' : ''} ${disabled ? 'is-disabled' : ''}`.trim()}
      data-testid="pin-input"
    >
      <div className="u026-row" onMouseDown={() => inputRef.current?.focus()}>
        {Array.from({ length: PIN_MAX_LENGTH }, (_, index) => {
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
          maxLength={PIN_MAX_LENGTH}
          value={digits}
          disabled={disabled}
          aria-label={label}
          aria-invalid={invalid}
          onChange={(event) => {
            const next = event.target.value.replace(/\D/g, '').slice(0, PIN_MAX_LENGTH);
            onChange(next);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              if (digits.length >= PIN_MIN_LENGTH) submitRef.current?.(digits);
            }
          }}
        />
      </div>
    </div>
  );
}
