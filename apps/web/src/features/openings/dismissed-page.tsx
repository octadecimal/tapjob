import type { OpeningItem } from '@tapjob/shared';
import { Link } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { showToast } from '../../state/ui-store';
import {
  createClientOperationKey,
  fetchDismissedOpenings,
  restoreOpeningApi,
} from './api';
import { formatShortDate } from './format';

type DismissedState =
  | { readonly phase: 'loading'; readonly items: readonly OpeningItem[] }
  | { readonly phase: 'ready'; readonly items: readonly OpeningItem[] }
  | { readonly phase: 'error'; readonly items: readonly OpeningItem[]; readonly message: string };

export function DismissedOpeningsPage() {
  const [state, setState] = useState<DismissedState>({ phase: 'loading', items: [] });
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadDismissed = useCallback(async () => {
    setState((prev) => ({ phase: 'loading', items: prev.items }));
    try {
      const response = await fetchDismissedOpenings();
      setState({ phase: 'ready', items: response.dismissed });
    } catch (error) {
      setState((prev) => ({
        phase: 'error',
        items: prev.items,
        message: error instanceof Error ? error.message : 'Unable to load dismissed openings.',
      }));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchDismissedOpenings()
      .then((response) => {
        if (!cancelled) {
          setState({ phase: 'ready', items: response.dismissed });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState((prev) => ({
            phase: 'error',
            items: prev.items,
            message: error instanceof Error ? error.message : 'Unable to load dismissed openings.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRestore = async (opening: OpeningItem) => {
    setRestoringId(opening.recordId);
    setActionError(null);
    try {
      await restoreOpeningApi(opening.recordId, createClientOperationKey('ui_restore'));
      showToast('Put back in Openings for a fresh check.');
      await loadDismissed();
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'Could not restore that opening.',
      );
    } finally {
      setRestoringId(null);
    }
  };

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

      <header className="grid gap-1">
        <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
          Dismissed
        </h1>
        <p className="tapjob-supporting">
          Tapjob won&apos;t show these again or apply to them. Put one back any time to run a fresh
          check.
        </p>
      </header>

      {state.phase === 'error' ? (
        <Panel role="alert" className="grid gap-3">
          <p className="tapjob-item-title text-destructive">Could not load dismissed openings</p>
          <p className="tapjob-supporting">{state.message}</p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void loadDismissed();
              }}
            >
              Retry
            </Button>
          </div>
        </Panel>
      ) : null}

      {actionError !== null ? (
        <Inset role="alert" className="grid gap-1">
          <p className="tapjob-label text-destructive">Restore failed</p>
          <p className="tapjob-supporting">{actionError}</p>
        </Inset>
      ) : null}

      {state.phase === 'loading' && state.items.length === 0 ? (
        <Panel className="grid gap-2" aria-busy="true">
          <div className="h-5 w-40 rounded bg-muted" />
          <div className="h-4 w-56 rounded bg-muted" />
        </Panel>
      ) : state.items.length > 0 ? (
        <ul className="divide-y divide-border overflow-hidden rounded-[16px] border border-border bg-card">
          {state.items.map((item) => (
            <li
              key={item.recordId}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
            >
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="tapjob-item-title break-words text-foreground">{item.title}</span>
                <span className="break-words text-foreground">{item.employer}</span>
                <span className="tapjob-supporting">
                  {item.dismissedAt !== null
                    ? `You dismissed it ${formatShortDate(item.dismissedAt)}`
                    : 'Dismissed'}
                </span>
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                pending={restoringId === item.recordId}
                disabled={restoringId !== null}
                onClick={() => {
                  void handleRestore(item);
                }}
              >
                Put back
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <Panel className="grid gap-1">
          <p className="tapjob-item-title">Nothing dismissed</p>
          <p className="tapjob-supporting">
            Jobs you mark &ldquo;Not for me&rdquo; are kept here.
          </p>
        </Panel>
      )}
      </div>
    </AppShell>
  );
}
