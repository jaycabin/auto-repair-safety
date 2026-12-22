// Lucian UX/UI Prompt #047 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#047
/**
 * Port of the "Period segmented control" from #047 (the period switch part of the
 * stats block; the KPI roll/area chart from #047 are not duplicated here).
 * Kept: 16px track / 12px knob radii, 4px inset, 38px options, 14px 680 labels,
 * measured knob offset, asymmetric glides (right .3s ease when moving right,
 * left .5s spring + .07s delay; mirrored when moving left), option pressed scale
 * .94, hover/active colors, 2px focus ring, and roving radio keyboard support
 * with wrapping ←/→/↑/↓. Adapted to project tokens and 3 options, controlled by React.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';

export interface PeriodOption<T extends string> {
  value: T;
  label: string;
}

export function ReportsPeriodControl<T extends string>({
  value,
  options,
  onChange,
  label,
  className = '',
}: {
  value: T;
  options: ReadonlyArray<PeriodOption<T>>;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  const segRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [knob, setKnob] = useState<{ left: number; right: number }>({ left: 4, right: 4 });
  const [direction, setDirection] = useState<'go-r' | 'go-l' | ''>('');
  const activeIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

  const placeKnob = () => {
    const seg = segRef.current;
    const active = optionRefs.current[activeIndex];
    if (!seg || !active) return;
    setKnob({
      left: active.offsetLeft,
      right: Math.max(0, seg.clientWidth - active.offsetLeft - active.offsetWidth),
    });
  };

  useLayoutEffect(() => {
    placeKnob();
    const seg = segRef.current;
    if (!seg || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => placeKnob());
    observer.observe(seg);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, options.length]);

  useEffect(() => {
    // 选项数量或字体加载导致按钮宽度变化时重新测量。
    const frame = window.requestAnimationFrame(() => placeKnob());
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.length]);

  const selectIndex = (index: number, focus = false) => {
    const bounded = ((index % options.length) + options.length) % options.length;
    const next = options[bounded];
    if (!next) return;
    if (bounded !== activeIndex) {
      setDirection(bounded > activeIndex ? 'go-r' : 'go-l');
      onChange(next.value);
    }
    if (focus) optionRefs.current[bounded]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      selectIndex(index + 1, true);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      selectIndex(index - 1, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectIndex(0, true);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectIndex(options.length - 1, true);
    }
  };

  return (
    <div
      ref={segRef}
      className={`rpt-seg ${direction ? direction : ''} ${className}`.trim()}
      role="radiogroup"
      aria-label={label}
      style={{ '--period-n': options.length } as CSSProperties}
    >
      <span
        className="rpt-knob"
        aria-hidden="true"
        style={{ '--l': `${knob.left}px`, '--r': `${knob.right}px` } as CSSProperties}
      />
      {options.map((option, index) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            ref={(element) => {
              optionRefs.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className="rpt-opt"
            onClick={() => selectIndex(index)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
