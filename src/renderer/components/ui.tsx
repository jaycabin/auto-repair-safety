import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Car,
  Cigarette,
  CircleAlert,
  CircleCheck,
  CircleX,
  CloudFog,
  Flame,
  Footprints,
  Glasses,
  Hand,
  HardHat,
  Info,
  LoaderCircle,
  MapPin,
  Moon,
  Mountain,
  PersonStanding,
  Shirt,
  Smartphone,
  TriangleAlert,
  Users,
  VenetianMask,
  Wrench,
} from 'lucide-react';
import type { EventRecord, ReviewStatus, RuleKey, Severity, ZoneKind } from '../../shared/types';
import {
  REVIEW_LABEL,
  SEVERITY_LABEL,
  SEVERITY_RANK,
  SEVERITY_SHORT,
  ZONE_KIND_LABEL,
  eventMessage,
  eventTitle,
  ruleMeta,
} from '../lib/format';

export const RULE_ICON: Record<RuleKey, LucideIcon> = {
  helmet: HardHat,
  vest: Shirt,
  fall: PersonStanding,
  phone: Smartphone,
  zone: MapPin,
  running: Footprints,
  sleeping: Moon,
  climbing: Mountain,
  smoking: Cigarette,
  goggles: Glasses,
  gloves: Hand,
  mask: VenetianMask,
  occupancy: Users,
  vehicle: Car,
  fire: Flame,
  smoke: CloudFog,
};

const SEVERITY_TONE: Record<Severity, string> = {
  high: 'red',
  medium: 'amber',
  low: 'blue',
};

const REVIEW_TONE: Record<ReviewStatus, string> = {
  open: 'amber',
  confirmed: 'green',
  false_positive: 'gray',
};

export function SeverityBadge({
  severity,
  short = false,
  className = '',
}: {
  severity: Severity;
  short?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`status tone-${SEVERITY_TONE[severity] ?? 'gray'} ${className}`.trim()}
      title={SEVERITY_LABEL[severity]}
    >
      <span className="status-dot" aria-hidden="true" />
      {short ? SEVERITY_SHORT[severity] : SEVERITY_LABEL[severity]}
    </span>
  );
}

export function ReviewBadge({ status, className = '' }: { status: ReviewStatus; className?: string }) {
  return (
    <span className={`status tone-${REVIEW_TONE[status]} ${className}`.trim()}>
      <span className="status-dot" aria-hidden="true" />
      {REVIEW_LABEL[status]}
    </span>
  );
}

export function ZoneKindBadge({ kind, className = '' }: { kind: ZoneKind; className?: string }) {
  const Icon = kind === 'undercar' ? Wrench : MapPin;
  return (
    <span className={`status tone-${kind === 'undercar' ? 'blue' : 'red'} ${className}`.trim()}>
      <Icon size={12} strokeWidth={1.9} aria-hidden="true" />
      {ZONE_KIND_LABEL[kind]}
    </span>
  );
}

export function sortBySeverity(events: EventRecord[]): EventRecord[] {
  return [...events].sort(
    (a, b) =>
      (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
      b.triggeredAt - a.triggeredAt,
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
  size = 'md',
  busy = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      className={`toggle toggle-${size} ${checked ? 'is-on' : ''}`}
      disabled={disabled || busy}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob">
        {busy ? <LoaderCircle size={10} className="spin" aria-hidden="true" /> : null}
      </span>
    </button>
  );
}

export function Spinner({ size = 18, className = '' }: { size?: number; className?: string }) {
  return (
    <LoaderCircle
      size={size}
      className={`spin ${className}`.trim()}
      aria-hidden="true"
      focusable="false"
    />
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-head-copy">
        <h1 className="page-title">{title}</h1>
        {description ? <p className="page-desc">{description}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  compact = false,
}: {
  icon: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={`empty ${compact ? 'is-compact' : ''}`.trim()}>
      <div className="empty-icon" aria-hidden="true">
        <Icon size={compact ? 18 : 24} strokeWidth={1.6} />
      </div>
      <div className="empty-title">{title}</div>
      {description ? <div className="empty-desc">{description}</div> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function InlineNotice({
  tone = 'info',
  children,
  action,
  onClose,
}: {
  tone?: 'info' | 'error' | 'warning' | 'success';
  children: ReactNode;
  action?: ReactNode;
  onClose?: () => void;
}) {
  const Icon =
    tone === 'error' || tone === 'warning' ? TriangleAlert : tone === 'success' ? CircleCheck : Info;
  return (
    <div className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={15} aria-hidden="true" />
      <div className="inline-notice-body">{children}</div>
      {action ? <div className="inline-notice-action">{action}</div> : null}
      {onClose ? (
        <button type="button" className="icon-plain" onClick={onClose} aria-label="关闭提示">
          <CircleX size={15} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function eventSummary(event: EventRecord): { title: string; message: string } {
  return { title: eventTitle(event), message: eventMessage(event) };
}

/* Shared helper for rule meta lookup in pages. */
export function ruleLabel(type: RuleKey): string {
  return ruleMeta(type).label;
}

export { CircleAlert };
