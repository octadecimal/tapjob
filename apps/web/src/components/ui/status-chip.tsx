import { AlertCircle, CheckCircle2, Clock, Info } from 'lucide-react';
import { cn } from './cn';

export type StatusTone = 'ok' | 'warn' | 'error' | 'neutral';

export interface StatusChipProps {
  readonly tone: StatusTone;
  readonly label: string;
  readonly className?: string;
}

const toneClasses: Record<StatusTone, string> = {
  ok: 'text-success',
  warn: 'text-warning',
  error: 'text-destructive',
  neutral: 'text-muted-foreground',
};

export function StatusChip({ tone, label, className }: StatusChipProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full bg-background border border-border px-[10px] py-[4px] text-[0.75rem] leading-[1.2] font-semibold whitespace-nowrap',
        toneClasses[tone],
        className,
      )}
    >
      {tone === 'ok' ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
      {tone === 'warn' ? <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
      {tone === 'error' ? <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
      {tone === 'neutral' ? <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
      <span>{label}</span>
    </span>
  );
}
