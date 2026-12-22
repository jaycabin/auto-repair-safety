// Lucian UX/UI Prompt #092 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#092
/**
 * Port of "Empty search that loosens filters" (#092) for the event queue.
 * Kept: the magnifier sweeping the empty shelf (3.6s ease-in-out scan), the
 * "remove one filter → N results" suggestion buttons (46px tall, 14px radius,
 * spring rise .45s with 80ms + .1s stagger, hover lift, pressed scale .97,
 * arrow slide, hover background), and the separate title. Suggestions come from
 * lib/reports.getFilterSuggestions so counts match the event library exactly.
 * Adapted: rendered inside the queue card (no search field / chips / product
 * grid; the page toolbar already owns those), project paper/ink tokens, and an
 * extra "重置筛选" pill. Decorative shelf is aria-hidden; buttons are real controls.
 */
import { RotateCcw } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { FilterSuggestion } from '../lib/reports';

export function EventsEmptySearch({
  suggestions,
  onRemove,
  onReset,
}: {
  suggestions: FilterSuggestion[];
  onRemove: (key: FilterSuggestion['key']) => void;
  onReset: () => void;
}) {
  return (
    <div className="ev-empty-search" data-testid="events-empty-search">
      <div className="ev-empty-art" aria-hidden="true">
        <svg viewBox="0 0 150 92">
          <path className="ev-empty-shelf" d="M8 30h134M8 56h134M8 82h134" />
          <g className="ev-empty-lens">
            <circle cx="30" cy="38" r="18" />
            <path className="ev-empty-lens-glint" d="M20 31a11 11 0 0 1 8-5" />
            <path d="M43 51l13 13" />
          </g>
        </svg>
      </div>
      <p className="ev-empty-title">没有符合条件的事件</p>
      <div className="ev-empty-suggestions">
        {suggestions.map((suggestion, index) => (
          <button
            key={suggestion.key}
            type="button"
            className="ev-empty-sg"
            style={{ '--i': index } as CSSProperties}
            onClick={() => onRemove(suggestion.key)}
            aria-label={`移除筛选：${suggestion.label}，显示 ${suggestion.count} 条`}
            data-testid={`empty-suggestion-${suggestion.key}`}
          >
            <span className="ev-empty-sg-label">{suggestion.label}</span>
            <span className="ev-empty-sg-count">
              <b>{suggestion.count}</b> 条
            </span>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8h9M8.5 4l4 4-4 4" />
            </svg>
          </button>
        ))}
        <button
          type="button"
          className="ev-empty-reset"
          onClick={onReset}
          data-testid="empty-reset-filters"
        >
          <RotateCcw size={14} aria-hidden="true" />
          重置筛选
        </button>
      </div>
    </div>
  );
}
