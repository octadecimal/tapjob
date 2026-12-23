import { Link } from '@tanstack/react-router';
import type { ApplicationDetailResponse, RecordEventType, RecordId } from '@tapjob/shared';
import {
  AlertCircle,
  Briefcase,
  Check,
  ChevronLeft,
  Clock,
  Copy,
  Mail,
  Pencil,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchApplicationDetail } from '../api/dashboard';
import { Button } from '../components/ui/button';
import { Inset, Panel } from '../components/ui/panel';
import { RecordStatusChip } from '../components/ui/record-status-chip';
import { formatTimestamp } from '../lib/format-time';
import { showToast } from '../state/ui-store';

function TimelineIcon({ eventType }: { readonly eventType: RecordEventType }) {
  switch (eventType) {
    case 'lead_saved':
    case 'lead_verified':
    case 'lead_rechecked':
    case 'lead_restored':
      return <Briefcase className="h-4 w-4" aria-hidden="true" />;
    case 'receipt_recorded':
      return <Mail className="h-4 w-4" aria-hidden="true" />;
    case 'attempt_paused':
    case 'review_invalidated':
    case 'attempt_invalidated':
      return <AlertCircle className="h-4 w-4" aria-hidden="true" />;
    case 'simulation_completed':
    case 'attempt_resumed':
      return <Check className="h-4 w-4" aria-hidden="true" />;
    case 'attempt_started':
    case 'attempt_restarted':
    case 'review_ready':
      return <Pencil className="h-4 w-4" aria-hidden="true" />;
    default:
      return <Clock className="h-4 w-4" aria-hidden="true" />;
  }
}

interface KeyedDetailState {
  readonly key: RecordId;
  readonly phase: 'loading' | 'ready' | 'error';
  readonly detail: ApplicationDetailResponse | null;
  readonly error: string | null;
}

export interface ApplicationDetailPaneProps {
  readonly recordId: RecordId;
  readonly headingLevel: 'h1' | 'h2';
}

export function ApplicationDetailPane({ recordId, headingLevel }: ApplicationDetailPaneProps) {
  const [state, setState] = useState<KeyedDetailState>({
    key: recordId,
    phase: 'loading',
    detail: null,
    error: null,
  });
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setState((prev) => ({
      key: recordId,
      phase: 'loading',
      detail: prev.key === recordId ? prev.detail : null,
      error: null,
    }));
    try {
      const result = await fetchApplicationDetail(recordId);
      if (seq !== requestSeqRef.current) {
        return;
      }
      setState({ key: recordId, phase: 'ready', detail: result, error: null });
    } catch (err) {
      if (seq !== requestSeqRef.current) {
        return;
      }
      setState({
        key: recordId,
        phase: 'error',
        detail: null,
        error: err instanceof Error ? err.message : 'Unable to load application details.',
      });
    }
  }, [recordId]);

  useEffect(() => {
    const controller = new AbortController();
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;

    void fetchApplicationDetail(recordId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return;
        }
        setState({ key: recordId, phase: 'ready', detail: result, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return;
        }
        setState({
          key: recordId,
          phase: 'error',
          detail: null,
          error: err instanceof Error ? err.message : 'Unable to load application details.',
        });
      });
    return () => {
      controller.abort();
    };
  }, [recordId]);

  const copyReference = async (ref: string) => {
    try {
      await navigator.clipboard.writeText(ref);
      showToast('Application reference copied.');
    } catch {
      showToast('Copy unavailable in this browser.');
    }
  };

  // Gate render by active recordId so stale details from a previous ID never render.
  const isCurrentKey = state.key === recordId;
  const detail = isCurrentKey ? state.detail : null;
  const error = isCurrentKey ? state.error : null;
  const loading = !isCurrentKey || state.phase === 'loading';
  const Heading = headingLevel;

  return (
    <div className="grid gap-4" data-testid="application-detail-pane">
      <Link
        to="/applications"
        search={{ group: 'all' }}
        className="tapjob-mobile-back inline-flex items-center gap-1 min-h-[44px] w-fit font-semibold text-link no-underline hover:underline -mt-2 -mb-1"
      >
        <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        <span>Applications</span>
      </Link>

      {error !== null ? (
        <Panel role="alert" className="grid gap-3" data-testid="detail-error">
          <p className="tapjob-item-title text-destructive">Could not load application</p>
          <p className="tapjob-supporting">{error}</p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              pending={loading}
              onClick={() => {
                void load();
              }}
            >
              Try again
            </Button>
          </div>
        </Panel>
      ) : null}

      {detail === null && loading ? (
        <Panel aria-busy="true" className="grid gap-3" data-testid="detail-loading">
          <div className="h-6 w-48 rounded bg-muted" />
          <div className="h-24 w-full rounded-[10px] bg-muted" />
        </Panel>
      ) : null}

      {detail !== null ? (
        <>
          <header className="grid gap-1">
            <Heading
              tabIndex={headingLevel === 'h1' ? -1 : undefined}
              className="tapjob-page-title break-words focus:outline-none"
            >
              {detail.record.title}
            </Heading>
            <p className="break-words">{detail.record.employer}</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <RecordStatusChip status={detail.record.status} />
              {detail.record.isSimulated ? (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-[0.75rem] font-semibold text-foreground"
                  data-testid="detail-simulation-badge"
                >
                  Simulation only — not sent to a real employer
                </span>
              ) : null}
            </div>
          </header>

          <Panel className="grid gap-3">
            <p className="break-words">{detail.summaryLine}</p>
            <p className="tapjob-supporting tapjob-tabular" data-testid="detail-last-checked">
              Last checked {formatTimestamp(detail.record.lastCheckedAt)}.
              {detail.isStale ? ' Status may be out of date.' : ''}
            </p>

            <Inset className="grid gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="grid gap-0.5 min-w-0">
                  <span className="tapjob-label">Application reference</span>
                  <code
                    className="tapjob-tabular text-[0.875rem] break-all text-foreground"
                    data-testid="detail-application-reference"
                  >
                    {detail.record.id}
                  </code>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void copyReference(detail.record.id);
                  }}
                >
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  <span>Copy ref</span>
                </Button>
              </div>
              <p className="tapjob-supporting tapjob-tabular text-[0.75rem]" data-testid="detail-revision">
                Revision {detail.record.revision} ·{' '}
                {detail.receiptCount === 1
                  ? '1 synthetic receipt tracked'
                  : `${String(detail.receiptCount)} synthetic receipts tracked`}
              </p>
            </Inset>

            {detail.record.status === 'ready_for_review' ? (
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="primary" className="sm:w-auto">
                  <Link to="/applications/$recordId/review" params={{ recordId: detail.record.id }}>
                    Review before simulation
                  </Link>
                </Button>
                <Button asChild variant="outline" size="sm">
                  <Link to="/needs-you">See Needs You</Link>
                </Button>
              </div>
            ) : detail.record.status === 'needs_you' ? (
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="primary" className="sm:w-auto">
                  <Link to="/needs-you">See what’s needed</Link>
                </Button>
                <Button asChild variant="outline" size="sm">
                  <Link to="/applications/$recordId/review" params={{ recordId: detail.record.id }}>
                    Open form handoff
                  </Link>
                </Button>
              </div>
            ) : detail.record.status === 'filling' ? (
              <div>
                <Button asChild variant="outline" size="sm">
                  <Link to="/applications/$recordId/review" params={{ recordId: detail.record.id }}>
                    Open form handoff
                  </Link>
                </Button>
              </div>
            ) : null}
          </Panel>

          <Panel className="grid gap-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="tapjob-section-title">What Happened</h2>
              <Button
                type="button"
                variant="text"
                size="sm"
                pending={loading}
                onClick={() => {
                  void load();
                }}
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Refresh</span>
              </Button>
            </div>
            <ol className="tapjob-timeline" data-testid="detail-timeline">
              {detail.timeline.map((item) => (
                <li key={item.event.id}>
                  <span className="tapjob-timeline-dot">
                    <TimelineIcon eventType={item.event.eventType} />
                  </span>
                  <span className="grid gap-0.5 min-w-0">
                    <span className="break-words">{item.label}</span>
                    <span className="tapjob-supporting tapjob-tabular">
                      {formatTimestamp(item.event.occurredAt)} · Rev {item.event.revision}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </Panel>
        </>
      ) : null}
    </div>
  );
}
