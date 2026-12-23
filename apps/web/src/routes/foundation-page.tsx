import type { HealthResponse } from '@tapjob/shared';
import { useCallback, useEffect, useState } from 'react';
import { fetchSameOriginHealth } from '../api/health';
import { Button } from '../components/ui/button';
import { Inset, Panel } from '../components/ui/panel';
import { StatusChip } from '../components/ui/status-chip';
import { ThemeToggleButton } from '../components/ui/theme-toggle';
import { showToast } from '../state/ui-store';

type HealthViewState =
  | { readonly phase: 'loading'; readonly data: HealthResponse | null }
  | { readonly phase: 'ready'; readonly data: HealthResponse }
  | { readonly phase: 'error'; readonly data: HealthResponse | null; readonly message: string };

function formatCheckedTime(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return isoTimestamp;
  }
  return date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function FoundationPage() {
  const [state, setState] = useState<HealthViewState>({ phase: 'loading', data: null });

  const checkHealth = useCallback(async (announceSuccess: boolean) => {
    setState((prev) => ({ phase: 'loading', data: prev.data }));
    try {
      const data = await fetchSameOriginHealth();
      setState({ phase: 'ready', data });
      if (announceSuccess) {
        showToast('Connection checked.');
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unable to reach the Tapjob service.';
      setState((prev) => ({ phase: 'error', data: prev.data, message }));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchSameOriginHealth()
      .then((data) => {
        if (!cancelled) {
          setState({ phase: 'ready', data });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          const message =
            error instanceof Error ? error.message : 'Unable to reach the Tapjob service.';
          setState((prev) => ({ phase: 'error', data: prev.data, message }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isPending = state.phase === 'loading';
  const health = state.data;

  return (
    <div className="mx-auto w-full max-w-[40rem] grid gap-4">
      <header className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center">
            <img
              src="/brand/logo.svg"
              alt="Tapjob"
              width={140}
              height={36}
              className="tapjob-brand-light h-9 w-auto"
            />
            <img
              src="/brand/logo-on-dark.svg"
              alt="Tapjob"
              width={140}
              height={36}
              className="tapjob-brand-dark h-9 w-auto"
            />
          </div>
          <ThemeToggleButton variant="compact" />
        </div>
        <h1 className="tapjob-page-title">Service Status</h1>
        <p className="tapjob-supporting">
          This preview checks the same-origin Tapjob web app, API, and disposable SQLite database.
        </p>
      </header>

      <Panel aria-labelledby="health-heading" className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="health-heading" className="tapjob-section-title">
            Same-Origin Health
          </h2>
          {state.phase === 'error' ? (
            <StatusChip tone="error" label="Unavailable" />
          ) : health?.status === 'ok' ? (
            <StatusChip tone="ok" label="Healthy" />
          ) : (
            <StatusChip tone="warn" label="Checking" />
          )}
        </div>

        {state.phase === 'error' ? (
          <Inset role="alert" className="grid gap-2">
            <p className="tapjob-item-title text-destructive">Could not reach the API</p>
            <p className="tapjob-supporting">{state.message}</p>
          </Inset>
        ) : null}

        <dl className="grid gap-2">
          <Inset className="flex flex-wrap items-center justify-between gap-2">
            <dt className="tapjob-label">API service</dt>
            <dd data-testid="health-service" className="tapjob-supporting text-foreground">
              {health?.service ?? 'Checking…'}
            </dd>
          </Inset>
          <Inset className="flex flex-wrap items-center justify-between gap-2">
            <dt className="tapjob-label">SQLite storage</dt>
            <dd data-testid="health-database" className="tapjob-supporting text-foreground">
              {health !== null ? (health.database === 'ok' ? 'Connected' : 'Error') : 'Checking…'}
            </dd>
          </Inset>
          <Inset className="flex flex-wrap items-center justify-between gap-2">
            <dt className="tapjob-label">Schema version</dt>
            <dd
              data-testid="health-schema-version"
              className="tapjob-supporting tapjob-tabular text-foreground"
            >
              {health !== null ? `v${String(health.schemaVersion)}` : '—'}
            </dd>
          </Inset>
          <Inset className="flex flex-wrap items-center justify-between gap-2">
            <dt className="tapjob-label">Last checked</dt>
            <dd
              data-testid="health-checked-at"
              className="tapjob-supporting tapjob-tabular text-foreground"
            >
              {health !== null ? formatCheckedTime(health.timestamp) : 'Checking…'}
            </dd>
          </Inset>
        </dl>

        <Button
          type="button"
          variant="primary"
          pending={isPending}
          onClick={() => {
            void checkHealth(true);
          }}
        >
          {state.phase === 'error' ? 'Retry connection' : 'Check connection again'}
        </Button>
      </Panel>
    </div>
  );
}
