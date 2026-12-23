import { CONNECTION_ROUTE_PATHS, type ConnectionStatusResponse } from '@tapjob/shared';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { StatusChip } from '../../components/ui/status-chip';
import { IdentityEntryShell, RequireAuth } from '../identity';
import { fetchConnectionStatus } from './api';

function extractFirstName(displayName: string): string {
  const first = displayName.trim().split(/\s+/)[0];
  return first !== undefined && first.length > 0 ? first : 'there';
}

function formatReadbackTime(iso: string | null): string {
  if (iso === null) {
    return 'Not confirmed yet';
  }
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function SetupSummaryContent() {
  const [status, setStatus] = useState<ConnectionStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setStatus(await fetchConnectionStatus());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load setup summary.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchConnectionStatus()
      .then((next) => {
        if (!cancelled) {
          setStatus(next);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load setup summary.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const firstName =
    status !== null ? extractFirstName(status.participantDisplayName) : 'there';

  return (
    <main
      className="mx-auto w-full max-w-[40rem] px-4 pt-5"
      style={{ paddingBottom: 'calc(40px + env(safe-area-inset-bottom))' }}
    >
      <IdentityEntryShell
        footer={
          <Button asChild variant="primary">
            <a href="/" className="!text-primary-foreground no-underline">
              Go to your dashboard
            </a>
          </Button>
        }
      >
        {loading && status === null ? (
          <Panel aria-busy="true" className="grid gap-2">
            <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
              Loading your setup summary…
            </h1>
            <p className="tapjob-supporting">Checking your ChatGPT connection status.</p>
          </Panel>
        ) : null}

        {error !== null ? (
          <Inset role="alert" className="grid gap-2">
            <p className="tapjob-label text-destructive">{error}</p>
            <div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  void load();
                }}
              >
                Try again
              </Button>
            </div>
          </Inset>
        ) : null}

        {status !== null ? (
          <div className="grid gap-4">
            <div className="grid gap-2">
              <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                You’re set, {firstName}
              </h1>
              <p>
                {status.connected
                  ? 'ChatGPT is connected and confirmed it can read your Tapjob account. You can review or disconnect it any time.'
                  : status.state === 'refresh_needed'
                    ? 'ChatGPT access expired and needs a refresh before Tapjob shows Connected again.'
                    : 'One step is left. Tapjob can’t search for jobs until ChatGPT is connected and confirmed. You can connect it any time.'}
              </p>
            </div>

            <Panel className="grid gap-3">
              <dl className="grid gap-2.5">
                <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
                  <dt className="tapjob-supporting">Account</dt>
                  <dd className="break-words text-foreground">{status.participantEmail}</dd>
                </div>
                <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2">
                  <dt className="tapjob-supporting">ChatGPT</dt>
                  <dd>
                    {status.connected ? (
                      <StatusChip tone="ok" label="Connected" />
                    ) : status.state === 'pending_readback' ? (
                      <StatusChip tone="warn" label="Waiting for readback" />
                    ) : status.state === 'refresh_needed' ? (
                      <StatusChip tone="warn" label="Refresh needed" />
                    ) : status.state === 'reconnection_required' ? (
                      <StatusChip tone="warn" label="Reconnection needed" />
                    ) : (
                      <StatusChip tone="neutral" label="Not connected yet" />
                    )}
                  </dd>
                </div>
                <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
                  <dt className="tapjob-supporting">Confirmed</dt>
                  <dd className="tapjob-tabular text-foreground">
                    {formatReadbackTime(status.lastReadbackAt ?? status.lastVerifiedAt)}
                  </dd>
                </div>
                <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
                  <dt className="tapjob-supporting">Guidance</dt>
                  <dd className="tapjob-tabular text-foreground">
                    Version {status.guidance.version}
                  </dd>
                </div>
              </dl>
            </Panel>

            <p className="tapjob-supporting">
              <a
                href={CONNECTION_ROUTE_PATHS.connect}
                className="inline-flex min-h-[44px] items-center font-semibold text-link underline-offset-4 hover:underline"
              >
                {status.connected ? 'Manage ChatGPT connection' : 'Connect ChatGPT now'}
              </a>
            </p>
          </div>
        ) : null}
      </IdentityEntryShell>
    </main>
  );
}

export function SetupSummaryScreen() {
  return (
    <RequireAuth>
      <SetupSummaryContent />
    </RequireAuth>
  );
}
