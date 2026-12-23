import type { OpeningItem, OpeningListResponse, OpeningsFilter, RecordId } from '@tapjob/shared';
import { Link, useNavigate } from '@tanstack/react-router';
import { Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { showToast } from '../../state/ui-store';
import {
  createClientOperationKey,
  createReadySetSnapshotApi,
  dismissOpeningApi,
  fetchOpeningDetail,
  fetchOpenings,
  recheckOpeningApi,
  searchControlledCatalog,
} from './api';
import {
  OpeningDetailCard,
  OpeningRowButton,
} from './components';
import { formatShortTimestamp, pluralize } from './format';

export interface OpeningsWorkspaceProps {
  readonly filter: OpeningsFilter;
  readonly selectedRecordId?: RecordId;
}

type LoadState =
  | { readonly phase: 'loading'; readonly data: OpeningListResponse | null }
  | { readonly phase: 'ready'; readonly data: OpeningListResponse }
  | { readonly phase: 'error'; readonly data: OpeningListResponse | null; readonly message: string };

export function OpeningsWorkspace({ filter, selectedRecordId }: OpeningsWorkspaceProps) {
  const navigate = useNavigate();
  const [state, setState] = useState<LoadState>({ phase: 'loading', data: null });
  const [searching, setSearching] = useState(false);
  const [startingBatch, setStartingBatch] = useState(false);
  const [detailBusy, setDetailBusy] = useState<'apply' | 'recheck' | 'dismiss' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [searchBanner, setSearchBanner] = useState<string | null>(null);
  const [fallbackDetail, setFallbackDetail] = useState<{
    readonly recordId: RecordId;
    readonly item: OpeningItem | null;
  } | null>(null);

  const loadOpenings = useCallback(async (activeFilter: OpeningsFilter) => {
    setState((prev) => ({ phase: 'loading', data: prev.data }));
    try {
      const data = await fetchOpenings(activeFilter);
      setState({ phase: 'ready', data });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unable to load openings right now.';
      setState((prev) => ({ phase: 'error', data: prev.data, message }));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchOpenings(filter)
      .then((data) => {
        if (!cancelled) {
          setState({ phase: 'ready', data });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          const message =
            error instanceof Error ? error.message : 'Unable to load openings right now.';
          setState((prev) => ({ phase: 'error', data: prev.data, message }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [filter]);

  const data = state.data;
  const openings = data?.openings ?? [];
  const totalActiveCount = (data?.readyCount ?? 0) + (data?.checkFirstCount ?? 0);

  const listOpening: OpeningItem | undefined =
    selectedRecordId !== undefined
      ? openings.find((item) => item.recordId === selectedRecordId)
      : openings[0];

  useEffect(() => {
    if (selectedRecordId === undefined || state.phase !== 'ready' || listOpening !== undefined) {
      return;
    }
    if (fallbackDetail?.recordId === selectedRecordId) {
      return;
    }
    let cancelled = false;
    void fetchOpeningDetail(selectedRecordId)
      .then((item) => {
        if (!cancelled) {
          setFallbackDetail({ recordId: selectedRecordId, item });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFallbackDetail({ recordId: selectedRecordId, item: null });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRecordId, state.phase, listOpening, fallbackDetail?.recordId]);

  const activeFallback =
    selectedRecordId !== undefined && fallbackDetail?.recordId === selectedRecordId
      ? fallbackDetail
      : null;

  const activeOpening: OpeningItem | undefined =
    listOpening ?? (activeFallback?.item ?? undefined);

  const detailMovedOutOfFilter =
    selectedRecordId !== undefined &&
    state.phase === 'ready' &&
    listOpening === undefined &&
    activeOpening !== undefined &&
    filter !== 'all';

  const handleFilterChange = (nextFilter: OpeningsFilter) => {
    setActionError(null);
    setFallbackDetail(null);
    void navigate({
      to: '/openings',
      search: { filter: nextFilter },
    });
  };

  const handleSearchNow = async () => {
    setSearching(true);
    setActionError(null);
    setSearchBanner(null);
    try {
      const result = await searchControlledCatalog(createClientOperationKey('ui_search'));
      await loadOpenings(filter);
      if (result.roleInferenceRequired && result.roleInferencePrompt !== null) {
        setSearchBanner(result.roleInferencePrompt);
        showToast('Role inference needed in ChatGPT.');
      } else {
        const savedCount = result.saved.length;
        const summary = `${pluralize(result.counts.ready, '1 opening ready', '# openings ready')}, ${pluralize(result.counts.checkFirst, '1 needs a check first', '# need a check first')}. ${pluralize(result.counts.excludedMismatch, '1 excluded for must-haves', '# excluded for must-haves')}.`;
        setSearchBanner(summary);
        showToast(
          savedCount > 0
            ? `Saved ${pluralize(savedCount, '1 opening', '# openings')}.`
            : 'Controlled catalog checked.',
        );
      }
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'Could not search the controlled catalog.',
      );
    } finally {
      setSearching(false);
    }
  };

  const handleStartBatchReview = async () => {
    setStartingBatch(true);
    setActionError(null);
    try {
      const snapshot = await createReadySetSnapshotApi({
        scope: 'batch',
        operationKey: createClientOperationKey('ui_batch_snap'),
      });
      await navigate({
        to: '/openings/review/$snapshotId',
        params: { snapshotId: snapshot.id },
      });
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'Could not create ready-set snapshot.',
      );
    } finally {
      setStartingBatch(false);
    }
  };

  const handleApplySingle = async (opening: OpeningItem) => {
    setDetailBusy('apply');
    setActionError(null);
    try {
      const snapshot = await createReadySetSnapshotApi({
        scope: 'single',
        recordId: opening.recordId,
        operationKey: createClientOperationKey('ui_single_snap'),
      });
      await navigate({
        to: '/openings/review/$snapshotId',
        params: { snapshotId: snapshot.id },
      });
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'Could not start single-job review.',
      );
      await loadOpenings(filter);
    } finally {
      setDetailBusy(null);
    }
  };

  const handleRecheck = async (opening: OpeningItem) => {
    setDetailBusy('recheck');
    setActionError(null);
    try {
      const updated = await recheckOpeningApi(
        opening.recordId,
        createClientOperationKey('ui_recheck'),
      );
      setFallbackDetail({ recordId: updated.recordId, item: updated });
      const movedOutOfFilter =
        (filter === 'check_first' && updated.status !== 'check_first') ||
        (filter === 'ready' && updated.status !== 'ready');
      if (selectedRecordId === undefined && movedOutOfFilter) {
        await navigate({
          to: '/openings/$recordId',
          params: { recordId: updated.recordId },
          search: { filter },
        });
      }
      await loadOpenings(filter);
      showToast(
        updated.status === 'ready'
          ? 'Fresh check passed. Ready to apply.'
          : 'Checked. Still needs your review first.',
        3000,
        { preserveNextNavigation: selectedRecordId === undefined && movedOutOfFilter },
      );
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not recheck opening.');
    } finally {
      setDetailBusy(null);
    }
  };

  const handleDismiss = async (opening: OpeningItem) => {
    setDetailBusy('dismiss');
    setActionError(null);
    try {
      await dismissOpeningApi(
        opening.recordId,
        createClientOperationKey('ui_dismiss'),
        'Marked Not for me',
      );
      setFallbackDetail(null);
      showToast('Moved to Dismissed.', 3000, {
        preserveNextNavigation: selectedRecordId !== undefined,
      });
      if (selectedRecordId !== undefined) {
        await navigate({ to: '/openings', search: { filter } });
      }
      await loadOpenings(filter);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not dismiss opening.');
    } finally {
      setDetailBusy(null);
    }
  };

  const hasDetailFocus = selectedRecordId !== undefined;
  const profileIncomplete = data !== null && !data.profileSetupComplete;

  return (
    <AppShell activeSection="openings" wide>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)] xl:items-start">
        <section
          aria-label="Openings list"
          className={`grid min-w-0 content-start gap-4 ${hasDetailFocus ? 'hidden xl:grid' : 'grid'}`}
        >
          <header className="grid gap-1">
            {hasDetailFocus ? (
              <h2 className="tapjob-page-title">Openings</h2>
            ) : (
              <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                Openings
              </h1>
            )}
            <p className="tapjob-supporting">
              {data?.lastSearchedAt !== null && data?.lastSearchedAt !== undefined ? (
                <>
                  Searched{' '}
                  <span className="tapjob-tabular">{formatShortTimestamp(data.lastSearchedAt)}</span>
                  . Controlled catalog only.
                </>
              ) : (
                'Controlled catalog openings that fit your latest profile appear here.'
              )}
            </p>
          </header>

          {searchBanner !== null ? (
            <Inset role="status" className="tapjob-supporting text-foreground">
              {searchBanner}
            </Inset>
          ) : null}

          {state.phase === 'error' ? (
            <Panel role="alert" className="grid gap-3">
              <p className="tapjob-item-title text-destructive">Could not load openings</p>
              <p className="tapjob-supporting">{state.message}</p>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void loadOpenings(filter);
                  }}
                >
                  Retry
                </Button>
              </div>
            </Panel>
          ) : null}

          <div
            role="group"
            aria-label="Show"
            className="-mx-4 flex gap-2 overflow-x-auto px-4 py-0.5 lg:mx-0 lg:px-0"
          >
            {(
              [
                ['all', 'All', totalActiveCount],
                ['ready', 'Ready to apply', data?.readyCount ?? 0],
                ['check_first', 'Check first', data?.checkFirstCount ?? 0],
              ] as const
            ).map(([key, label, count]) => {
              const pressed = filter === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={pressed}
                  onClick={() => {
                    handleFilterChange(key);
                  }}
                  className={`tapjob-interactive inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] px-3.5 text-[0.875rem] font-semibold whitespace-nowrap ${
                    pressed
                      ? 'border-foreground bg-foreground text-background'
                      : 'border-border-strong bg-transparent text-foreground hover:bg-muted'
                  }`}
                >
                  <span>{label}</span>
                  <span className="tapjob-tabular">{count}</span>
                </button>
              );
            })}
          </div>

          {state.phase === 'loading' && data === null ? (
            <Panel className="grid gap-3" aria-busy="true">
              <div className="h-5 w-40 rounded bg-muted" />
              <div className="h-4 w-56 rounded bg-muted" />
              <div className="h-4 w-48 rounded bg-muted" />
            </Panel>
          ) : profileIncomplete ? (
            <Panel className="grid gap-2">
              <p className="tapjob-item-title">Finish your profile first</p>
              <p className="tapjob-supporting">
                Tapjob checks every controlled catalog opening against your latest profile and
                must-haves.
              </p>
              <div className="pt-1">
                <Button asChild variant="primary" size="sm">
                  <Link to="/start">Finish setup</Link>
                </Button>
              </div>
            </Panel>
          ) : openings.length > 0 ? (
            <ul className="divide-y divide-border overflow-hidden rounded-[16px] border border-border bg-card">
              {openings.map((opening) => (
                <OpeningRowButton
                  key={opening.recordId}
                  opening={opening}
                  isCurrent={activeOpening?.recordId === opening.recordId}
                  onSelect={(item) => {
                    setActionError(null);
                    void navigate({
                      to: '/openings/$recordId',
                      params: { recordId: item.recordId },
                      search: { filter },
                    });
                  }}
                />
              ))}
            </ul>
          ) : (
            <Panel className="grid gap-2">
              <p className="tapjob-item-title">No openings here yet</p>
              <p className="tapjob-supporting">
                Jobs that fit your profile are saved here after each search.
              </p>
              <div className="pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  pending={searching}
                  disabled={searching}
                  onClick={() => {
                    void handleSearchNow();
                  }}
                >
                  <Search className="mr-1.5 inline h-4 w-4" aria-hidden="true" />
                  Search controlled catalog
                </Button>
              </div>
            </Panel>
          )}

          <p className="tapjob-supporting">Saving a job here does not apply to it.</p>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
            <button
              type="button"
              disabled={searching}
              onClick={() => {
                void handleSearchNow();
              }}
              className="tapjob-interactive inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 font-semibold text-link hover:underline disabled:opacity-60"
            >
              <span>{searching ? 'Searching catalog…' : 'Search controlled catalog'}</span>
            </button>
            <Link
              to="/openings/dismissed"
              className="inline-flex min-h-[44px] items-center gap-1 font-semibold text-link no-underline hover:underline"
            >
              <span>Dismissed</span>
              <span className="tapjob-tabular">({data?.dismissedCount ?? 0})</span>
            </Link>
          </div>

          {actionError !== null && !hasDetailFocus ? (
            <Inset role="alert" className="grid gap-1">
              <p className="tapjob-label text-destructive">Action could not finish</p>
              <p className="tapjob-supporting">{actionError}</p>
            </Inset>
          ) : null}

          {(data?.readyCount ?? 0) > 0 && !profileIncomplete ? (
            <div className="tapjob-actionbar">
              <Button
                type="button"
                variant="primary"
                className="lg:w-auto lg:min-w-[14rem] lg:justify-self-start xl:border-border-strong xl:bg-transparent xl:text-foreground xl:hover:bg-muted"
                pending={startingBatch}
                disabled={startingBatch}
                onClick={() => {
                  void handleStartBatchReview();
                }}
              >
                {pluralize(
                  data?.readyCount ?? 0,
                  'Apply to 1 ready job',
                  'Apply to # ready jobs',
                )}
              </Button>
            </div>
          ) : null}
        </section>

        <section
          aria-label="Opening details"
          className={`grid min-w-0 content-start gap-4 xl:sticky xl:top-8 ${
            hasDetailFocus ? 'grid' : 'hidden xl:grid'
          }`}
        >
          {activeOpening !== undefined ? (
            <>
              {detailMovedOutOfFilter ? (
                <Inset
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-2 text-[0.875rem]"
                >
                  <span>
                    This opening is now{' '}
                    <strong>
                      {activeOpening.status === 'ready'
                        ? 'Ready to apply'
                        : activeOpening.status === 'check_first'
                          ? 'Check first'
                          : 'Dismissed'}
                    </strong>{' '}
                    and is outside your current filter.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigate({
                        to: '/openings/$recordId',
                        params: { recordId: activeOpening.recordId },
                        search: { filter: 'all' },
                      });
                    }}
                    className="tapjob-interactive inline-flex min-h-[44px] cursor-pointer items-center text-[0.875rem] font-semibold text-accent-text hover:underline"
                  >
                    Show in All
                  </button>
                </Inset>
              ) : null}
              <OpeningDetailCard
                opening={activeOpening}
                headingLevel={hasDetailFocus ? 'h1' : 'h2'}
                mustHavesCount={data?.profile?.mustHaves.length ?? 0}
                onBack={
                  hasDetailFocus
                    ? () => {
                        setFallbackDetail(null);
                        void navigate({ to: '/openings', search: { filter } });
                      }
                    : undefined
                }
                onApplySingle={(item) => {
                  void handleApplySingle(item);
                }}
                onRecheck={(item) => {
                  void handleRecheck(item);
                }}
                onDismiss={(item) => {
                  void handleDismiss(item);
                }}
                busyAction={detailBusy}
                inlineError={actionError}
              />
            </>
          ) : hasDetailFocus &&
            state.phase === 'ready' &&
            activeFallback?.item === null ? (
            <Panel role="alert" className="grid gap-3">
              <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                Opening Not Found
              </h1>
              <p className="tapjob-supporting">
                That opening is no longer in your active list. Check Openings or Dismissed.
              </p>
              <div>
                <Button asChild variant="primary" size="sm">
                  <Link to="/openings" search={{ filter: 'all' }}>
                    Back to Openings
                  </Link>
                </Button>
              </div>
            </Panel>
          ) : hasDetailFocus && state.phase === 'ready' ? (
            <Panel className="grid gap-3" aria-busy="true">
              <div className="h-6 w-48 rounded bg-muted" />
              <div className="h-4 w-32 rounded bg-muted" />
              <div className="h-24 w-full rounded bg-muted" />
            </Panel>
          ) : null}
        </section>
      </div>
    </AppShell>
  );
}
