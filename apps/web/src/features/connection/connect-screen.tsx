import {
  CONNECTION_ROUTE_PATHS,
  type ConnectionState,
  type ConnectionStatusResponse,
  type McpGrantId,
  type McpGrantStatus,
} from '@tapjob/shared';
import { ChevronLeft, Copy, Laptop, MessageSquare, RefreshCw, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { StatusChip, type StatusTone } from '../../components/ui/status-chip';
import { showToast } from '../../state/ui-store';
import { getSessionCsrfToken, RequireAuth } from '../identity';
import {
  fetchConnectionStatus,
  revokeConnectionGrant,
  skipConnectionRequest,
} from './api';

function formatTimestamp(iso: string | null): string {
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

function getStatusBadge(
  state: ConnectionState,
): { readonly tone: StatusTone; readonly label: string } {
  switch (state) {
    case 'connected':
      return { tone: 'ok', label: 'Connected' };
    case 'pending_readback':
      return { tone: 'warn', label: 'Waiting for readback' };
    case 'refresh_needed':
      return { tone: 'warn', label: 'Refresh needed' };
    case 'reconnection_required':
      return { tone: 'warn', label: 'Reconnection needed' };
    case 'skipped':
      return { tone: 'neutral', label: 'Skipped for now' };
    case 'not_connected':
      return { tone: 'neutral', label: 'Not connected yet' };
  }
}

function getGrantBadge(
  status: McpGrantStatus,
  hasVerifiedReadback: boolean,
): { readonly tone: StatusTone; readonly label: string } {
  switch (status) {
    case 'active':
      return hasVerifiedReadback
        ? { tone: 'ok', label: 'Connected' }
        : { tone: 'warn', label: 'Waiting for readback' };
    case 'refresh_needed':
      return { tone: 'warn', label: 'Refresh needed' };
    case 'revoked':
      return { tone: 'neutral', label: 'Disconnected' };
    case 'expired':
      return { tone: 'neutral', label: 'Expired' };
  }
}

function getStatusDescription(status: ConnectionStatusResponse): string {
  switch (status.state) {
    case 'connected':
      return `ChatGPT signed in and confirmed it can read your Tapjob account (${formatTimestamp(status.lastReadbackAt)}).`;
    case 'pending_readback':
      return 'You approved a new connection, and Tapjob is waiting for ChatGPT to read back your account on this connection before marking it connected.';
    case 'refresh_needed':
      return 'Current access expired and is waiting for ChatGPT to refresh. If refresh fails, reconnect below.';
    case 'reconnection_required':
      return 'Your previous ChatGPT connection expired or was disconnected. Follow the steps below to reconnect.';
    case 'skipped':
      return 'You chose to do this later. Tapjob will only show Connected after ChatGPT signs in and reads back your account.';
    case 'not_connected':
      return 'Tapjob marks this connected only after ChatGPT signs in and confirms an authenticated readback.';
  }
}

async function copyTextToClipboard(text: string, toastMessage: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(toastMessage);
  } catch {
    showToast('Select the text above to copy it.');
  }
}

function ConnectScreenContent() {
  const [status, setStatus] = useState<ConnectionStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [revokingId, setRevokingId] = useState<McpGrantId | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<McpGrantId | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const next = await fetchConnectionStatus();
      setStatus(next);
      if (isRefresh) {
        showToast(
          next.connected
            ? 'ChatGPT connection confirmed.'
            : next.state === 'refresh_needed'
              ? 'Access expired. Waiting for ChatGPT to refresh.'
              : 'Checked connection status. Waiting for authenticated readback.',
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not load connection status.');
    } finally {
      setLoading(false);
      setRefreshing(false);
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
          setError(err instanceof Error ? err.message : 'Could not load connection status.');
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

  async function handleSkip() {
    const csrf = getSessionCsrfToken();
    if (csrf === null) {
      setError('Your sign-in session expired. Refresh this page to sign in again.');
      return;
    }
    setSkipping(true);
    setError(null);
    try {
      await skipConnectionRequest(csrf);
      showToast('Saved. You can connect ChatGPT later.');
      window.location.assign(CONNECTION_ROUTE_PATHS.summary);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save your choice right now.');
    } finally {
      setSkipping(false);
    }
  }

  async function handleRevoke(grantId: McpGrantId) {
    const csrf = getSessionCsrfToken();
    if (csrf === null) {
      setError('Your sign-in session expired. Refresh this page to sign in again.');
      return;
    }
    setRevokingId(grantId);
    setError(null);
    try {
      await revokeConnectionGrant(grantId, csrf);
      setConfirmRevokeId(null);
      showToast('ChatGPT connection disconnected.');
      const next = await fetchConnectionStatus();
      setStatus(next);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not disconnect ChatGPT.');
    } finally {
      setRevokingId(null);
    }
  }

  const badge = status !== null ? getStatusBadge(status.state) : null;
  const inviterFirstName = status?.inviterDisplayName?.split(' ')[0] ?? null;

  return (
    <main
      className="mx-auto w-full max-w-[40rem] px-4 pt-5"
      style={{ paddingBottom: 'calc(40px + env(safe-area-inset-bottom))' }}
    >
      <div className="mx-auto -mb-6 grid min-h-[calc(100dvh-2.25rem)] w-full max-w-[30rem] grid-rows-[auto_1fr_auto] lg:mt-[calc(4vh-1.25rem)] lg:mb-0 lg:min-h-0 lg:overflow-hidden lg:rounded-[16px] lg:border lg:border-border lg:bg-card">
        <header className="flex items-center gap-2 pt-1 pb-2 lg:px-4 lg:pt-3">
          <a
            href="/"
            aria-label="Back"
            className="tapjob-interactive inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-[12px] text-foreground hover:bg-muted"
          >
            <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          </a>
          <div className="grid flex-1 gap-1.5">
            <span className="tapjob-supporting tapjob-tabular">Step 6 of 6</span>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <span className="block h-full w-full rounded-full bg-foreground" />
            </div>
          </div>
        </header>

        <div className="grid content-start gap-5 py-4 lg:px-4">
          <div className="grid gap-2">
            <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
              Connect ChatGPT
            </h1>
            <p>
              Tapjob works together with ChatGPT. ChatGPT searches for jobs and fills in forms.
              Tapjob keeps your list and your answers.
            </p>
          </div>

          {loading && status === null ? (
            <Panel aria-busy="true" className="grid gap-2">
              <p className="tapjob-item-title">Checking connection status…</p>
              <p className="tapjob-supporting">Loading your private Tapjob setup details.</p>
            </Panel>
          ) : null}

          {error !== null ? (
            <Inset role="alert" className="grid gap-2">
              <p className="tapjob-label text-destructive">{error}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  void loadStatus(false);
                }}
              >
                Try again
              </Button>
            </Inset>
          ) : null}

          {status !== null && badge !== null ? (
            <>
              <Panel className="grid gap-2.5" data-testid="connection-status-panel">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="tapjob-item-title">Connection Status</h2>
                  <StatusChip tone={badge.tone} label={badge.label} />
                </div>
                <p className="tapjob-supporting">{getStatusDescription(status)}</p>
                {status.accessExpiresAt !== null ? (
                  <p className="tapjob-supporting tapjob-tabular">
                    Current access valid until {formatTimestamp(status.accessExpiresAt)}
                  </p>
                ) : null}
                {status.lastVerifiedAt !== null && status.lastVerifiedAt !== status.lastReadbackAt ? (
                  <p className="tapjob-supporting tapjob-tabular">
                    Last verified earlier: {formatTimestamp(status.lastVerifiedAt)}
                  </p>
                ) : null}
                <p className="tapjob-supporting tapjob-tabular">
                  Runtime guidance v{status.guidance.version} · Signed in as{' '}
                  {status.participantEmail}
                </p>
              </Panel>

              <ol className="grid gap-3" aria-label="Setup steps">
                <li className="grid grid-cols-[28px_1fr] gap-2.5">
                  <span
                    aria-hidden="true"
                    className="grid h-7 w-7 place-items-center rounded-full bg-muted text-[0.875rem] font-semibold"
                  >
                    1
                  </span>
                  <span>
                    Copy your private Tapjob address and pre-registered client ID below and add them
                    to your ChatGPT MCP connection (OAuth 2.1 with PKCE, no client secret).
                  </span>
                </li>
                <li className="grid grid-cols-[28px_1fr] gap-2.5">
                  <span
                    aria-hidden="true"
                    className="grid h-7 w-7 place-items-center rounded-full bg-muted text-[0.875rem] font-semibold"
                  >
                    2
                  </span>
                  <span>Copy the setup message below and paste it into ChatGPT.</span>
                </li>
                <li className="grid grid-cols-[28px_1fr] gap-2.5">
                  <span
                    aria-hidden="true"
                    className="grid h-7 w-7 place-items-center rounded-full bg-muted text-[0.875rem] font-semibold"
                  >
                    3
                  </span>
                  <span>When ChatGPT asks, sign in to Tapjob and tap Allow.</span>
                </li>
              </ol>

              <Inset className="grid gap-3" data-testid="manual-mcp-config">
                <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
                  <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Manual connection details (no secrets)
                </span>
                <div className="grid gap-1.5">
                  <span className="tapjob-label">Server URL</span>
                  <code
                    data-testid="mcp-endpoint-url"
                    className="block break-all rounded-[8px] bg-card px-2.5 py-2 text-[0.875rem] font-semibold text-foreground"
                  >
                    {status.mcpEndpointUrl}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="w-full"
                    onClick={() => {
                      void copyTextToClipboard(
                        status.mcpEndpointUrl,
                        'Copied connection address.',
                      );
                    }}
                  >
                    <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Copy address</span>
                  </Button>
                </div>

                <div className="grid gap-1.5">
                  <span className="tapjob-label">Pre-registered Client ID (no secret)</span>
                  <code
                    data-testid="mcp-client-id"
                    className="block break-all rounded-[8px] bg-card px-2.5 py-2 text-[0.875rem] font-semibold text-foreground"
                  >
                    {status.manualConfig.clientId}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="w-full"
                    onClick={() => {
                      void copyTextToClipboard(
                        status.manualConfig.clientId,
                        'Copied client ID.',
                      );
                    }}
                  >
                    <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Copy client ID</span>
                  </Button>
                </div>

                <p className="tapjob-supporting">
                  Recommended scopes: {status.manualConfig.recommendedScopes.join(' ')}
                </p>
                <p className="tapjob-supporting" data-testid="external-compatibility-note">
                  {status.manualConfig.externalCompatibilityNote}
                </p>
              </Inset>

              <Inset className="grid gap-2.5">
                <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
                  <MessageSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Setup message
                </span>
                <blockquote
                  data-testid="copyable-connect-prompt"
                  className="m-0 font-semibold text-foreground"
                >
                  “{status.copyablePrompt}”
                </blockquote>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={() => {
                    void copyTextToClipboard(status.copyablePrompt, 'Copied setup message.');
                  }}
                >
                  <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Copy</span>
                </Button>
              </Inset>

              <Panel className="grid gap-2">
                <details>
                  <summary className="flex min-h-[44px] cursor-pointer items-center gap-2 font-semibold text-link">
                    <Laptop className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Need help on your phone? Use a laptop</span>
                  </summary>
                  <div className="grid gap-2 pt-2">
                    <p className="tapjob-supporting">
                      It can be easier to add the connection on a laptop. Open Tapjob on a laptop
                      signed in with {status.participantEmail}, enter the server URL and client ID
                      above in ChatGPT, and approve once.
                    </p>
                    <p className="tapjob-supporting">
                      Once ChatGPT reads back your status, come back to this phone and tap Check
                      connection.
                      {inviterFirstName !== null
                        ? ` You can also ask ${inviterFirstName} to help walk through setup on a laptop.`
                        : ''}
                    </p>
                  </div>
                </details>
              </Panel>

              {status.grants.length > 0 ? (
                <Panel className="grid gap-3">
                  <h2 className="tapjob-item-title">Saved Connections</h2>
                  <ul className="grid gap-3 divide-y divide-border">
                    {status.grants.map((grant) => {
                      const isRevoking = revokingId === grant.id;
                      const isConfirming = confirmRevokeId === grant.id;
                      const grantBadge = getGrantBadge(grant.status, grant.hasVerifiedReadback);
                      const canDisconnect =
                        grant.status === 'active' || grant.status === 'refresh_needed';
                      return (
                        <li key={grant.id} className="grid gap-2 pt-3 first:pt-0">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="tapjob-item-title">{grant.clientName}</span>
                            <StatusChip tone={grantBadge.tone} label={grantBadge.label} />
                          </div>
                          <p className="tapjob-supporting tapjob-tabular">
                            Readback: {formatTimestamp(grant.lastReadbackAt)}
                          </p>
                          <p className="tapjob-supporting">
                            Permissions: {grant.scopes.join(', ')}
                          </p>
                          {canDisconnect ? (
                            isConfirming ? (
                              <Inset className="grid gap-2">
                                <p className="tapjob-label">
                                  Disconnect {grant.clientName}? ChatGPT will need your approval
                                  again to reconnect.
                                </p>
                                <div className="flex flex-wrap gap-2">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="destructive"
                                    pending={isRevoking}
                                    onClick={() => {
                                      void handleRevoke(grant.id);
                                    }}
                                  >
                                    Confirm disconnect
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={isRevoking}
                                    onClick={() => {
                                      setConfirmRevokeId(null);
                                    }}
                                  >
                                    Keep connected
                                  </Button>
                                </div>
                              </Inset>
                            ) : (
                              <div>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="destructive"
                                  onClick={() => {
                                    setConfirmRevokeId(grant.id);
                                  }}
                                >
                                  Disconnect
                                </Button>
                              </div>
                            )
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </Panel>
              ) : null}
            </>
          ) : null}
        </div>

        <footer className="sticky bottom-0 grid gap-1 border-t border-border bg-background pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] lg:static lg:border-t-0 lg:bg-transparent lg:px-4 lg:pt-3 lg:pb-5">
          {status?.connected === true ? (
            <Button asChild variant="primary">
              <a
                href={CONNECTION_ROUTE_PATHS.summary}
                className="!text-primary-foreground no-underline"
              >
                Continue
              </a>
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              pending={refreshing}
              onClick={() => {
                void loadStatus(true);
              }}
            >
              <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Check connection</span>
            </Button>
          )}
          <Button
            type="button"
            variant="text"
            pending={skipping}
            onClick={() => {
              void handleSkip();
            }}
          >
            I’ll do this later
          </Button>
        </footer>
      </div>
    </main>
  );
}

export function ConnectScreen() {
  return (
    <RequireAuth>
      <ConnectScreenContent />
    </RequireAuth>
  );
}
