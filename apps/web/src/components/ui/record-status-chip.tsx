import type { RecordStatus } from '@tapjob/shared';
import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import { cn } from './cn';

export interface RecordStatusChipProps {
  readonly status: RecordStatus;
  readonly className?: string;
}

const STATUS_META: Record<
  RecordStatus,
  { readonly label: string; readonly tone: 'ok' | 'warn' | 'neutral'; readonly icon: 'check' | 'alert' | 'clock' | 'target' | 'none' }
> = {
  ready: { label: 'Ready to apply', tone: 'neutral', icon: 'none' },
  check_first: { label: 'Check first', tone: 'warn', icon: 'alert' },
  needs_you: { label: 'Needs you', tone: 'warn', icon: 'alert' },
  ready_for_review: { label: 'Ready for review', tone: 'warn', icon: 'target' },
  filling: { label: 'In progress', tone: 'neutral', icon: 'clock' },
  simulated: { label: 'Simulated', tone: 'ok', icon: 'check' },
  dismissed: { label: 'Dismissed', tone: 'neutral', icon: 'none' },
};

const TONE_CLASSES = {
  ok: 'text-success',
  warn: 'text-warning',
  neutral: 'text-foreground',
} as const;

export function TapTargetIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      className={cn('h-3.5 w-3.5 shrink-0', className)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function RecordStatusChip({ status, className }: RecordStatusChipProps) {
  const meta = STATUS_META[status];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full bg-background border border-border px-[10px] py-[4px] text-[0.75rem] leading-[1.2] font-semibold whitespace-nowrap',
        TONE_CLASSES[meta.tone],
        className,
      )}
    >
      {meta.icon === 'check' ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
      {meta.icon === 'alert' ? <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
      {meta.icon === 'clock' ? <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
      {meta.icon === 'target' ? <TapTargetIcon /> : null}
      <span>{meta.label}</span>
    </span>
  );
}
