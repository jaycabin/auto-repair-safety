/* Lucian UX/UI Prompt #426 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#426 */
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';

const STRIP = '01234567890123456789'.split('');

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function targetsFor(value: number): Record<number, number> {
  const chars = String(Math.max(0, Math.round(value))).split('').reverse();
  return Object.fromEntries(chars.map((char, place) => [place, Number(char) + 10]));
}

/**
 * Port of Lucian #426 Stats, adapted to the KPI ledger's integer counters:
 * each digit is an odometer column over 0–9 twice, revealed from zero with a 70ms
 * stagger, rolling to changed values, and re-rolling a full turn on hover.
 */
export function RollingNumber({ value }: { value: number }) {
  const safeValue = Math.max(0, Math.round(value));
  const chars = String(safeValue).split('').reverse();
  const targets = targetsFor(safeValue);

  const [offsets, setOffsets] = useState<Record<number, number>>(() =>
    prefersReducedMotion()
      ? targets
      : Object.fromEntries(chars.map((_, place) => [place, 0])),
  );
  const [instant, setInstant] = useState(false);
  const firstRef = useRef(true);
  const busyRef = useRef(0);
  const rafRef = useRef(0);

  useEffect(() => {
    if (prefersReducedMotion()) {
      setOffsets(targetsFor(safeValue));
      return undefined;
    }
    if (firstRef.current) {
      firstRef.current = false;
      const timer = window.setTimeout(() => setOffsets(targetsFor(safeValue)), 90);
      return () => window.clearTimeout(timer);
    }
    setOffsets(targetsFor(safeValue));
    return undefined;
  }, [safeValue]);

  useEffect(
    () => () => {
      window.cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const handleReroll = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.pointerType !== 'mouse' || prefersReducedMotion()) return;
    const now = Date.now();
    if (now - busyRef.current < 900) return;
    busyRef.current = now;

    const current = String(safeValue).split('').reverse();
    setInstant(true);
    setOffsets(Object.fromEntries(current.map((char, place) => [place, Number(char)])));
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = window.requestAnimationFrame(() => {
        setInstant(false);
        setOffsets(targetsFor(safeValue));
      });
    });
  };

  return (
    <>
      <span className="lx-roll" aria-hidden="true" onPointerEnter={handleReroll}>
        {[...chars].reverse().map((_, renderIndex) => {
          const place = chars.length - 1 - renderIndex;
          return (
            <span key={place} className="lx-roll-col">
              <span
                className={`lx-roll-strip ${instant ? 'is-instant' : ''}`.trim()}
                style={
                  {
                    '--d': offsets[place] ?? 0,
                    '--k': renderIndex,
                  } as CSSProperties
                }
              >
                {STRIP.map((digit, index) => (
                  <b key={index}>{digit}</b>
                ))}
              </span>
            </span>
          );
        })}
      </span>
      <span className="visually-hidden">{safeValue}</span>
    </>
  );
}
