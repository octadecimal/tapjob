import type { OpeningItem, OpeningRuleCheck } from '@tapjob/shared';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { StatusChip } from '../../components/ui/status-chip';
import { formatShortDate, formatShortTimestamp } from './format';

export function OpeningStatusChip({ status }: { readonly status: OpeningItem['status'] }) {
  if (status === 'ready') {
    return <StatusChip tone="neutral" label="Ready to apply" />;
  }
  if (status === 'check_first') {
    return <StatusChip tone="warn" label="Check first" />;
  }
  return <StatusChip tone="neutral" label="Dismissed" />;
}

export function VerifiedBadge({
  opening,
  compact = false,
}: {
  readonly opening: OpeningItem;
  readonly compact?: boolean;
}) {
  if (!opening.isVerifiedOpening) {
    return (
      <span className="inline-flex items-center gap-1 text-[0.75rem] font-semibold text-warning">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{opening.freshness === 'stale' ? 'Stale check' : 'Needs fresh check'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[0.75rem] font-semibold text-success">
      <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        {compact ? `Verified ${formatShortDate(opening.checkedAt)}` : 'Verified opening'}
      </span>
    </span>
  );
}

export function RuleCheckRow({ check }: { readonly check: OpeningRuleCheck }) {
  const isConfirmed = check.verdict === 'confirmed';
  const isMismatch = check.verdict === 'mismatch';
  const statusLabel = isConfirmed
    ? 'Confirmed'
    : isMismatch
      ? 'Does not match'
      : check.verdict === 'unrecognized_rule'
        ? 'Needs your check'
        : "Posting doesn't say";

  return (
    <li className="flex gap-2.5 py-2.5 first:pt-0 last:pb-0">
      <span
        className={
          isConfirmed
            ? 'mt-0.5 shrink-0 text-success'
            : isMismatch
              ? 'mt-0.5 shrink-0 text-destructive'
              : 'mt-0.5 shrink-0 text-warning'
        }
        aria-hidden="true"
      >
        {isConfirmed ? (
          <CheckCircle2 className="h-5 w-5" />
        ) : (
          <AlertCircle className="h-5 w-5" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[1rem] leading-[1.4]">
          <strong className="font-semibold">{check.label}</strong>{' '}
          <span className="tapjob-supporting">· {statusLabel}</span>
        </p>
        <p className="tapjob-supporting">{check.detail}</p>
      </div>
    </li>
  );
}

export interface OpeningDetailCardProps {
  readonly opening: OpeningItem;
  readonly headingLevel: 'h1' | 'h2';
  readonly mustHavesCount: number;
  readonly onBack?: (() => void) | undefined;
  readonly onApplySingle: (opening: OpeningItem) => void;
  readonly onRecheck: (opening: OpeningItem) => void;
  readonly onDismiss: (opening: OpeningItem) => void;
  readonly busyAction: 'apply' | 'recheck' | 'dismiss' | null;
  readonly inlineError: string | null;
}

export function OpeningDetailCard({
  opening,
  headingLevel,
  mustHavesCount,
  onBack,
  onApplySingle,
  onRecheck,
  onDismiss,
  busyAction,
  inlineError,
}: OpeningDetailCardProps) {
  const canStartSingleReview =
    opening.status === 'ready' && opening.isVerifiedOpening && !opening.profileOutdated;

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      {onBack !== undefined ? (
        <button
          type="button"
          onClick={onBack}
          className="tapjob-interactive -ml-1.5 -mt-2 inline-flex min-h-[44px] w-fit cursor-pointer items-center gap-1 rounded-[12px] px-1.5 font-semibold text-link hover:bg-muted xl:hidden"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          <span>Openings</span>
        </button>
      ) : null}

      <header className="grid gap-1">
        {headingLevel === 'h1' ? (
          <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
            {opening.title}
          </h1>
        ) : (
          <h2 className="tapjob-page-title">{opening.title}</h2>
        )}
        <p>{opening.employer}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <OpeningStatusChip status={opening.status} />
          {opening.profileOutdated ? (
            <StatusChip tone="warn" label="Profile changed" />
          ) : null}
        </div>
      </header>

      <Panel aria-label="Opening facts" className="min-w-0">
        <dl className="grid min-w-0 gap-2.5">
          <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
            <dt className="tapjob-supporting">Pay</dt>
            <dd className="[overflow-wrap:anywhere]">{opening.paySummary}</dd>
          </div>
          <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
            <dt className="tapjob-supporting">Where</dt>
            <dd className="[overflow-wrap:anywhere]">{opening.location}</dd>
          </div>
          <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
            <dt className="tapjob-supporting">Hours</dt>
            <dd className="[overflow-wrap:anywhere]">{opening.schedule}</dd>
          </div>
          <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
            <dt className="tapjob-supporting">Why it fits</dt>
            <dd className="[overflow-wrap:anywhere]">{opening.fitSummary}</dd>
          </div>
        </dl>
      </Panel>

      <Panel className="grid gap-3">
        <h2 className="tapjob-section-title">Your Must-Haves</h2>
        {mustHavesCount > 0 && opening.ruleChecks.length > 0 ? (
          <ul className="divide-y divide-border">
            {opening.ruleChecks.map((check) => (
              <RuleCheckRow key={`${check.ruleKind}:${check.ruleText}`} check={check} />
            ))}
          </ul>
        ) : (
          <p className="tapjob-supporting">
            You haven&apos;t set any must-haves yet. Add them in Profile and Tapjob checks every
            job against them.
          </p>
        )}
      </Panel>

      <Panel className="grid gap-2">
        <VerifiedBadge opening={opening} />
        {opening.isVerifiedOpening ? (
          <p className="tapjob-supporting">
            Open in the controlled catalog when we checked{' '}
            <span className="tapjob-tabular">{formatShortTimestamp(opening.checkedAt)}</span> (
            {opening.postingVersion}). We check again before you apply.
          </p>
        ) : (
          <div className="grid gap-1.5">
            {opening.checkFirstReasons.map((reason) => (
              <p key={reason} className="tapjob-supporting">
                {reason}
              </p>
            ))}
            <p className="tapjob-supporting">
              Last checked{' '}
              <span className="tapjob-tabular">{formatShortTimestamp(opening.checkedAt)}</span> (
              {opening.postingVersion}). Only a fresh check of the current fixture and profile can
              make a job ready.
            </p>
          </div>
        )}
        <Inset className="flex flex-wrap items-center justify-between gap-2">
          <span className="tapjob-supporting break-all text-foreground">{opening.siteDisplay}</span>
          <span className="text-[0.75rem] font-semibold text-muted-foreground">
            Controlled catalog fixture
          </span>
        </Inset>
      </Panel>

      {inlineError !== null ? (
        <Inset role="alert" className="grid gap-1">
          <p className="tapjob-label text-destructive">Could not update this opening</p>
          <p className="tapjob-supporting">{inlineError}</p>
        </Inset>
      ) : null}

      <div className="sticky bottom-0 z-10 -mx-4 grid gap-2 border-t border-border bg-background px-4 py-3 lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:p-0">
        {canStartSingleReview ? (
          <Button
            type="button"
            variant="primary"
            className="lg:w-auto lg:min-w-[14rem] lg:justify-self-start"
            pending={busyAction === 'apply'}
            disabled={busyAction !== null}
            onClick={() => {
              onApplySingle(opening);
            }}
          >
            Apply to this job
          </Button>
        ) : (
          <Button
            type="button"
            variant="primary"
            className="lg:w-auto lg:min-w-[14rem] lg:justify-self-start"
            pending={busyAction === 'recheck'}
            disabled={busyAction !== null}
            onClick={() => {
              onRecheck(opening);
            }}
          >
            <RefreshCw className="mr-1.5 inline h-4 w-4" aria-hidden="true" />
            Check opening again
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          className="lg:w-auto lg:min-w-[14rem] lg:justify-self-start"
          pending={busyAction === 'dismiss'}
          disabled={busyAction !== null}
          onClick={() => {
            onDismiss(opening);
          }}
        >
          Not for me
        </Button>
      </div>
    </div>
  );
}

export function OpeningRowButton({
  opening,
  isCurrent,
  onSelect,
}: {
  readonly opening: OpeningItem;
  readonly isCurrent: boolean;
  readonly onSelect: (opening: OpeningItem) => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={isCurrent ? 'true' : undefined}
        onClick={() => {
          onSelect(opening);
        }}
        className={`tapjob-interactive flex min-h-[44px] w-full cursor-pointer items-center gap-3 px-4 py-3.5 text-left hover:bg-muted ${
          isCurrent ? 'xl:bg-muted' : ''
        }`}
      >
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="tapjob-item-title break-words text-foreground">{opening.title}</span>
          <span className="break-words text-foreground">{opening.employer}</span>
          <span className="tapjob-supporting break-words">
            {opening.paySummary} · {opening.location} · {opening.schedule}
          </span>
          <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <OpeningStatusChip status={opening.status} />
            <VerifiedBadge opening={opening} compact />
          </span>
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </li>
  );
}

export function CopyPromptBox({
  label,
  text,
  onCopy,
}: {
  readonly label: string;
  readonly text: string;
  readonly onCopy: (text: string) => void;
}) {
  return (
    <Inset className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5">
      <span className="text-[0.75rem] font-semibold text-muted-foreground">{label}</span>
      <blockquote className="m-0 min-w-0 [overflow-wrap:anywhere] font-semibold text-foreground">
        &ldquo;{text}&rdquo;
      </blockquote>
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            onCopy(text);
          }}
        >
          <Copy className="mr-1.5 inline h-4 w-4" aria-hidden="true" />
          Copy
        </Button>
      </div>
    </Inset>
  );
}
