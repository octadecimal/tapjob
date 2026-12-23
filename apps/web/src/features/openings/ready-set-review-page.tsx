import type { ReadySetSnapshot, RecordId, SnapshotId, SnapshotItemAction } from '@tapjob/shared';
import { Link } from '@tanstack/react-router';
import { ChevronLeft, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { StatusChip } from '../../components/ui/status-chip';
import { showToast } from '../../state/ui-store';
import {
  createClientOperationKey,
  fetchReadySetSnapshotApi,
  finalizeReadySetSnapshotApi,
  updateReadySetSnapshotItemApi,
} from './api';
import { CopyPromptBox } from './components';
import { pluralize } from './format';

export interface ReadySetReviewPageProps {
  readonly snapshotId: SnapshotId;
}

type SnapshotState =
  | { readonly phase: 'loading'; readonly data: ReadySetSnapshot | null }
  | { readonly phase: 'ready'; readonly data: ReadySetSnapshot }
  | { readonly phase: 'error'; readonly data: ReadySetSnapshot | null; readonly message: string };

export function ReadySetReviewPage({ snapshotId }: ReadySetReviewPageProps) {
  const [state, setState] = useState<SnapshotState>({ phase: 'loading', data: null });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    setState((prev) => ({ phase: 'loading', data: prev.data }));
    try {
      const data = await fetchReadySetSnapshotApi(snapshotId);
      setState({ phase: 'ready', data });
    } catch (error) {
      setState((prev) => ({
        phase: 'error',
        data: prev.data,
        message: error instanceof Error ? error.message : 'Unable to load ready-set snapshot.',
      }));
    }
  }, [snapshotId]);

  useEffect(() => {
    let cancelled = false;
    void fetchReadySetSnapshotApi(snapshotId)
      .then((data) => {
        if (!cancelled) {
          setState({ phase: 'ready', data });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState((prev) => ({
            phase: 'error',
            data: prev.data,
            message:
              error instanceof Error ? error.message : 'Unable to load ready-set snapshot.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [snapshotId]);

  const snapshot = state.data;

  const handleItemAction = async (recordId: RecordId, action: SnapshotItemAction) => {
    if (snapshot === null) {
      return;
    }
    setBusyKey(`${recordId}:${action}`);
    setActionError(null);
    try {
      const updated = await updateReadySetSnapshotItemApi(snapshot.id, {
        expectedVersion: snapshot.version,
        recordId,
        action,
        operationKey: createClientOperationKey(`ui_snap_${action}`),
      });
      setState({ phase: 'ready', data: updated });
      if (action === 'not_now') {
        showToast('Skipped for this batch.');
      } else if (action === 'dismiss_job') {
        showToast('Dismissed from future searches.');
      } else {
        showToast('Put back in this review.');
      }
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'Could not update the ready-set snapshot.',
      );
      await loadSnapshot();
    } finally {
      setBusyKey(null);
    }
  };

  const handleFinalize = async () => {
    if (snapshot === null) {
      return;
    }
    setBusyKey('finalize');
    setActionError(null);
    try {
      const reviewed = await finalizeReadySetSnapshotApi(snapshot.id, {
        expectedVersion: snapshot.version,
        operationKey: createClientOperationKey('ui_snap_finalize'),
      });
      setState({ phase: 'ready', data: reviewed });
      showToast('Selection locked for handoff. No application was sent.');
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'Could not lock this selection.',
      );
      await loadSnapshot();
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopyPrompt = (text: string) => {
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(text).catch(() => undefined);
    }
    showToast('Copied.');
  };

  const totalEligibleInReview =
    snapshot !== null ? snapshot.includedCount + snapshot.leftOutCount : 0;

  const subtitle =
    snapshot === null
      ? 'Checking your fixed ready set.'
      : snapshot.status === 'reviewed'
        ? `${pluralize(snapshot.includedCount, '1 ready job is locked', '# ready jobs are locked')} in snapshot v${String(snapshot.version)}. Nothing is sent or simulated until you approve it.`
        : snapshot.includedCount === 0
          ? 'Every ready job has been taken out.'
          : snapshot.scope === 'single'
            ? 'This request covers only the single job you picked.'
            : snapshot.includedCount < totalEligibleInReview
              ? `${String(snapshot.includedCount)} of ${String(totalEligibleInReview)} ready jobs are included. Take out any you don't want this time.`
              : `${pluralize(snapshot.includedCount, 'Your 1 ready job is included.', 'All # of your ready jobs are included.')} Take out any you don't want this time.`;

  return (
    <AppShell activeSection="openings">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <Link
        to="/openings"
        search={{ filter: 'all' }}
        className="tapjob-interactive -ml-1.5 -mt-2 inline-flex min-h-[44px] w-fit items-center gap-1 rounded-[12px] px-1.5 font-semibold text-link no-underline hover:bg-muted"
      >
        <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        <span>Openings</span>
      </Link>

      <header className="grid min-w-0 gap-1">
        <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
          {snapshot?.status === 'reviewed' ? 'Reviewed Ready Set' : 'Review Jobs to Apply To'}
        </h1>
        <p className="tapjob-supporting">{subtitle}</p>
        {snapshot !== null ? (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <StatusChip
              tone={snapshot.status === 'reviewed' ? 'ok' : 'neutral'}
              label={
                snapshot.status === 'reviewed'
                  ? `Locked v${String(snapshot.version)}`
                  : `Draft snapshot v${String(snapshot.version)}`
              }
            />
            <StatusChip
              tone="neutral"
              label={snapshot.scope === 'single' ? 'Single-job scope' : 'Batch scope'}
            />
          </div>
        ) : null}
      </header>

      {state.phase === 'error' ? (
        <Panel role="alert" className="grid gap-3">
          <p className="tapjob-item-title text-destructive">Could not load this review</p>
          <p className="tapjob-supporting">{state.message}</p>
          <div>
            <Button asChild variant="outline" size="sm">
              <Link to="/openings" search={{ filter: 'all' }}>
                Back to Openings
              </Link>
            </Button>
          </div>
        </Panel>
      ) : null}

      {actionError !== null ? (
        <Inset role="alert" className="grid gap-1">
          <p className="tapjob-label text-destructive">Review update blocked</p>
          <p className="tapjob-supporting">{actionError}</p>
        </Inset>
      ) : null}

      {snapshot !== null ? (
        <>
          {snapshot.includedCount > 0 ? (
            <ul
              aria-label="Included ready jobs"
              className="divide-y divide-border overflow-hidden rounded-[16px] border border-border bg-card"
            >
              {snapshot.included.map((item) => (
                <li key={item.recordId} className="grid gap-2.5 px-4 py-3.5">
                  <div className="grid gap-0.5">
                    <span className="tapjob-item-title break-words text-foreground">
                      {item.title}
                    </span>
                    <span className="break-words text-foreground">{item.employer}</span>
                    <span className="tapjob-supporting break-words">
                      {item.paySummary} · {item.schedule} · {item.postingVersion}
                    </span>
                  </div>
                  {snapshot.status === 'draft' ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="flex-1 basis-[9rem]"
                        pending={busyKey === `${item.recordId}:not_now`}
                        disabled={busyKey !== null}
                        onClick={() => {
                          void handleItemAction(item.recordId, 'not_now');
                        }}
                      >
                        Not now
                        <span className="sr-only">
                          : {item.title}, {item.employer}
                        </span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="flex-1 basis-[9rem]"
                        pending={busyKey === `${item.recordId}:dismiss_job`}
                        disabled={busyKey !== null}
                        onClick={() => {
                          void handleItemAction(item.recordId, 'dismiss_job');
                        }}
                      >
                        Dismiss job
                        <span className="sr-only">
                          : {item.title}, {item.employer}
                        </span>
                      </Button>
                    </div>
                  ) : snapshot.status === 'reviewed' ? (
                    <div>
                      <Button asChild variant="outline" size="sm">
                        <Link
                          to="/applications/$recordId/review"
                          params={{ recordId: item.recordId }}
                          search={{ snapshotId: snapshot.id, snapshotVersion: snapshot.version }}
                        >
                          Open form handoff
                        </Link>
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <Panel className="grid gap-2">
              <p className="tapjob-item-title">No jobs left in this batch</p>
              <p className="tapjob-supporting">
                {snapshot.leftOutCount > 0
                  ? 'Put one back below, or go back to Openings.'
                  : 'New ready jobs show up here after the next search.'}
              </p>
              <div className="pt-1">
                <Button asChild variant="outline" size="sm">
                  <Link to="/openings" search={{ filter: 'all' }}>
                    Back to Openings
                  </Link>
                </Button>
              </div>
            </Panel>
          )}

          {snapshot.leftOutCount > 0 ? (
            <div className="grid gap-2">
              <h2 className="text-[0.875rem] font-semibold text-muted-foreground">Left Out</h2>
              <ul className="divide-y divide-border overflow-hidden rounded-[16px] border border-border bg-card">
                {snapshot.leftOut.map((item) => (
                  <li key={item.recordId} className="grid gap-2.5 px-4 py-3.5">
                    <div className="grid gap-0.5">
                      <span className="tapjob-item-title break-words text-foreground">
                        {item.title}
                      </span>
                      <span className="break-words text-foreground">{item.employer}</span>
                      <span className="tapjob-supporting">{item.reason}</span>
                    </div>
                    {snapshot.status === 'draft' && item.canUndo ? (
                      <div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          pending={busyKey === `${item.recordId}:undo`}
                          disabled={busyKey !== null}
                          onClick={() => {
                            void handleItemAction(item.recordId, 'undo');
                          }}
                        >
                          Undo
                          <span className="sr-only">
                            : put {item.title}, {item.employer} back
                          </span>
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {snapshot.excludedCount > 0 ? (
            <div className="grid gap-2">
              <h2 className="text-[0.875rem] font-semibold text-muted-foreground">
                Excluded From This Snapshot ({snapshot.excludedCount})
              </h2>
              <ul className="divide-y divide-border overflow-hidden rounded-[16px] border border-border bg-card">
                {snapshot.excluded.map((item) => (
                  <li key={item.recordId} className="grid gap-0.5 px-4 py-3.5">
                    <span className="tapjob-item-title break-words text-foreground">
                      {item.title}
                    </span>
                    <span className="break-words text-foreground">{item.employer}</span>
                    <span className="tapjob-supporting">{item.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <p className="tapjob-supporting">
            {snapshot.excludedCount > 0
              ? `${pluralize(snapshot.excludedCount, '1 job that needs a check first is not included.', '# jobs that need a check first are not included.')} `
              : ''}
            Jobs found later are never added. Nothing is sent or simulated until you explicitly
            approve it.
          </p>

          {snapshot.status === 'reviewed' && snapshot.handoffPrompt !== null ? (
            <Panel className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
              <div className="flex min-w-0 items-center gap-2 text-success">
                <ShieldCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
                <h2 className="tapjob-section-title min-w-0 [overflow-wrap:anywhere] text-foreground">
                  Handoff Bound to Selection
                </h2>
              </div>
              <dl className="grid min-w-0 gap-1.5 text-[0.875rem]">
                <div className="flex min-w-0 flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Snapshot</dt>
                  <dd className="tapjob-tabular min-w-0 [overflow-wrap:anywhere] font-semibold">
                    {snapshot.id} (v{snapshot.version})
                  </dd>
                </div>
                <div className="flex min-w-0 flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Selection fingerprint</dt>
                  <dd className="tapjob-tabular min-w-0 [overflow-wrap:anywhere] font-mono text-[0.75rem]">
                    {snapshot.selectionHash.slice(0, 16)}
                  </dd>
                </div>
                <div className="flex min-w-0 flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Simulation authorization</dt>
                  <dd className="min-w-0 [overflow-wrap:anywhere] font-semibold">
                    Not authorized by selection
                  </dd>
                </div>
              </dl>
              <CopyPromptBox
                label="Say this in ChatGPT"
                text={snapshot.handoffPrompt}
                onCopy={handleCopyPrompt}
              />
              <div>
                <Button asChild variant="outline">
                  <Link to="/openings" search={{ filter: 'all' }}>
                    Back to Openings
                  </Link>
                </Button>
              </div>
            </Panel>
          ) : snapshot.includedCount > 0 ? (
            <div className="tapjob-actionbar">
              <Button
                type="button"
                variant="primary"
                className="lg:w-auto lg:min-w-[14rem] lg:justify-self-start"
                pending={busyKey === 'finalize'}
                disabled={busyKey !== null}
                onClick={() => {
                  void handleFinalize();
                }}
              >
                {pluralize(
                  snapshot.includedCount,
                  'Continue with 1 job',
                  'Continue with # jobs',
                )}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
      </div>
    </AppShell>
  );
}
