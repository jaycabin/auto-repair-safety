import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Bell,
  CircleAlert,
  CircleCheck,
  CircleX,
  HardHat,
  Info,
  LoaderCircle,
  MapPin,
  PersonStanding,
  Shirt,
  Siren,
  Smartphone,
  TriangleAlert,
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

export type Tone = 'neutral' | 'amber' | 'cyan' | 'red' | 'green' | 'gray' | 'blue';

export const RULE_ICON: Record<RuleKey, LucideIcon> = {
  helmet: HardHat,
  vest: Shirt,
  fall: PersonStanding,
  phone: Smartphone,
  zone: MapPin,
};

export const SEVERITY_ICON: Record<Severity, LucideIcon> = {
  high: Siren,
  medium: TriangleAlert,
  low: Bell,
};

export const SEVERITY_TONE: Record<Severity, Tone> = {
  high: 'red',
  medium: 'amber',
  low: 'cyan',
};

export function Badge({
  tone = 'neutral',
  icon: Icon,
  children,
  title,
  className = '',
}: {
  tone?: Tone;
  icon?: LucideIcon;
  children: ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <span className={`badge badge-${tone} ${className}`.trim()} title={title}>
      {Icon ? <Icon size={12} strokeWidth={2.2} aria-hidden="true" /> : null}
      <span>{children}</span>
    </span>
  );
}

export function SeverityBadge({
  severity,
  short = false,
  className = '',
}: {
  severity: Severity;
  short?: boolean;
  className?: string;
}) {
  const Icon = SEVERITY_ICON[severity] ?? TriangleAlert;
  return (
    <Badge tone={SEVERITY_TONE[severity] ?? 'neutral'} icon={Icon} className={className}>
      {short ? `${SEVERITY_SHORT[severity]}优先级` : SEVERITY_LABEL[severity]}
    </Badge>
  );
}

export function ReviewBadge({ status, className = '' }: { status: ReviewStatus; className?: string }) {
  const tone: Tone =
    status === 'confirmed' ? 'green' : status === 'false_positive' ? 'gray' : 'amber';
  const Icon = status === 'confirmed' ? CircleCheck : status === 'false_positive' ? CircleX : CircleAlert;
  return (
    <Badge tone={tone} icon={Icon} className={className}>
      {REVIEW_LABEL[status]}
    </Badge>
  );
}

export function ZoneKindBadge({ kind, className = '' }: { kind: ZoneKind; className?: string }) {
  const Icon = kind === 'undercar' ? Wrench : MapPin;
  const tone: Tone = kind === 'undercar' ? 'cyan' : 'red';
  return (
    <Badge tone={tone} icon={Icon} className={className}>
      {ZONE_KIND_LABEL[kind]}
    </Badge>
  );
}

export function RuleTypeBadge({ type, className = '' }: { type: RuleKey; className?: string }) {
  const Icon = RULE_ICON[type] ?? MapPin;
  return (
    <Badge tone="neutral" icon={Icon} className={className}>
      {ruleMeta(type).shortLabel}
    </Badge>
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
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div className="page-header-main">
        <div className="eyebrow">
          <span className="eyebrow-mark" aria-hidden="true" />
          {eyebrow}
        </div>
        <h1 className="page-title">{title}</h1>
        {description ? <p className="page-desc">{description}</p> : null}
      </div>
      {actions ? <div className="page-header-actions">{actions}</div> : null}
    </div>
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
    <div className={`empty-state ${compact ? 'is-compact' : ''}`.trim()}>
      <div className="empty-icon" aria-hidden="true">
        <Icon size={compact ? 20 : 28} strokeWidth={1.7} />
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
  const Icon = tone === 'error' || tone === 'warning' ? TriangleAlert : tone === 'success' ? CircleCheck : Info;
  return (
    <div className={`inline-notice notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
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

export function StatTile({
  label,
  value,
  icon: Icon,
  tone = 'neutral',
  hint,
}: {
  label: string;
  value: ReactNode;
  icon: LucideIcon;
  tone?: Tone;
  hint?: string;
}) {
  return (
    <div className={`stat-tile stat-${tone}`} title={hint}>
      <div className="stat-icon" aria-hidden="true">
        <Icon size={17} />
      </div>
      <div className="stat-body">
        <div className="stat-value">{value}</div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  );
}

export function RulePill({ type, title }: { type: RuleKey; title?: string }) {
  const meta = ruleMeta(type);
  const Icon = RULE_ICON[type] ?? MapPin;
  return (
    <span className="rule-pill" title={title ?? meta.label}>
      <Icon size={13} aria-hidden="true" />
      {meta.shortLabel}
    </span>
  );
}

export function eventSummary(event: EventRecord): { title: string; message: string } {
  return { title: eventTitle(event), message: eventMessage(event) };
}
