import {
  IDENTITY_ROUTE_PATHS,
  parseOperationKey,
  type AccountStatus,
  type InvitationId,
  type OperationKey,
  type OperatorAccountView,
  type OperatorInvitationView,
  type ParticipantId,
} from '@tapjob/shared';
import { Copy } from 'lucide-react';
import { useCallback, useEffect, useState, type SyntheticEvent } from 'react';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { StatusChip, type StatusTone } from '../../components/ui/status-chip';
import { showToast } from '../../state/ui-store';
import {
  createOperatorInvitation,
  fetchOperatorAccounts,
  fetchOperatorInvitations,
  revokeOperatorInvitation,
  updateOperatorAccountStatus,
} from './api';
import { useAuthSession } from './auth-store';
import { RequireAuth } from './require-auth';

function formatShortDate(iso: string | null): string {
  if (iso === null) {
    return 'Never';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function invitationTone(status: OperatorInvitationView['status']): { tone: StatusTone; label: string } {
  switch (status) {
    case 'active':
      return { tone: 'ok', label: 'Active' };
    case 'redeemed':
      return { tone: 'neutral', label: 'Redeemed' };
    case 'revoked':
      return { tone: 'error', label: 'Revoked' };
    case 'expired':
      return { tone: 'warn', label: 'Expired' };
  }
}

function nextOperationKey(): OperationKey {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replaceAll('-', '')
      : String(Date.now());
  return parseOperationKey(`inv_op_${randomPart}`);
}

function OperatorAdminContent() {
  const auth = useAuthSession(false);
  const [accounts, setAccounts] = useState<OperatorAccountView[]>([]);
  const [invitations, setInvitations] = useState<OperatorInvitationView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [label, setLabel] = useState('');
  const [expiresInHours, setExpiresInHours] = useState<number>(168);
  const [pendingCreateKey, setPendingCreateKey] = useState<OperationKey>(() => nextOperationKey());
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [lastCreatedUrl, setLastCreatedUrl] = useState<string | null>(null);
  const [signOutPending, setSignOutPending] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const [confirmRevokeId, setConfirmRevokeId] = useState<InvitationId | null>(null);
  const [revokingId, setRevokingId] = useState<InvitationId | null>(null);

  const [confirmStatusChange, setConfirmStatusChange] = useState<{
    readonly participantId: ParticipantId;
    readonly nextStatus: AccountStatus;
  } | null>(null);
  const [updatingAccountId, setUpdatingAccountId] = useState<ParticipantId | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const csrfToken = auth.session?.authenticated === true ? auth.session.csrfToken : null;
  const selfParticipantId =
    auth.session?.authenticated === true ? auth.session.participant.participantId : null;

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [loadedAccounts, loadedInvitations] = await Promise.all([
        fetchOperatorAccounts(),
        fetchOperatorInvitations(),
      ]);
      setAccounts(loadedAccounts);
      setInvitations(loadedInvitations);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load operator data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([fetchOperatorAccounts(), fetchOperatorInvitations()])
      .then(([loadedAccounts, loadedInvitations]) => {
        if (!cancelled) {
          setAccounts(loadedAccounts);
          setInvitations(loadedInvitations);
          setLoadError(null);
          setLoading(false);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : 'Could not load operator data.');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCreateInvitation = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating || csrfToken === null) {
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const trimmedLabel = label.trim();
      const created = await createOperatorInvitation(
        {
          ...(trimmedLabel.length > 0 ? { label: trimmedLabel } : {}),
          expiresInHours,
          operationKey: pendingCreateKey,
        },
        csrfToken,
      );
      setInvitations((prev) => {
        const exists = prev.some((item) => item.id === created.invitation.id);
        return exists ? prev : [created.invitation, ...prev];
      });
      setLastCreatedUrl(
        created.invitePath !== null ? `${window.location.origin}${created.invitePath}` : null,
      );
      setLabel('');
      setPendingCreateKey(nextOperationKey());
      showToast('One-time invitation created.');
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Could not create invitation.');
    } finally {
      setCreating(false);
    }
  };

  const handleSignOut = async () => {
    if (signOutPending) {
      return;
    }
    setSignOutPending(true);
    setSignOutError(null);
    try {
      await auth.signOut();
      window.location.assign(IDENTITY_ROUTE_PATHS.signIn);
    } catch (error) {
      setSignOutError(error instanceof Error ? error.message : 'Could not sign out right now.');
      setSignOutPending(false);
    }
  };

  const handleCopyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      showToast('Invitation link copied.');
    } catch {
      showToast('Select and copy the invitation link above.');
    }
  };

  const handleRevoke = async (invitationId: InvitationId) => {
    if (revokingId !== null || csrfToken === null) {
      return;
    }
    setRevokingId(invitationId);
    setActionError(null);
    try {
      const updated = await revokeOperatorInvitation(invitationId, csrfToken);
      setInvitations((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setConfirmRevokeId(null);
      showToast('Invitation revoked.');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not revoke invitation.');
    } finally {
      setRevokingId(null);
    }
  };

  const handleToggleAccountStatus = async (
    participantId: ParticipantId,
    nextStatus: AccountStatus,
  ) => {
    if (updatingAccountId !== null || csrfToken === null) {
      return;
    }
    setUpdatingAccountId(participantId);
    setActionError(null);
    try {
      const updated = await updateOperatorAccountStatus(participantId, nextStatus, csrfToken);
      setAccounts((prev) =>
        prev.map((item) => (item.participantId === updated.participantId ? updated : item)),
      );
      setConfirmStatusChange(null);
      showToast(nextStatus === 'disabled' ? 'Account disabled.' : 'Account reactivated.');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not update account status.');
    } finally {
      setUpdatingAccountId(null);
    }
  };

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="tapjob-page-title">Accounts and Invitations</h1>
          <p className="tapjob-supporting">
            Administration is limited to accounts and one-time invitations. Participant jobs,
            applications, and answers remain private.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          pending={signOutPending}
          onClick={() => {
            void handleSignOut();
          }}
        >
          {signOutError !== null ? 'Retry sign out' : 'Sign out'}
        </Button>
      </header>

      {signOutError !== null ? (
        <Inset role="alert">
          <p className="tapjob-supporting text-destructive">{signOutError}</p>
        </Inset>
      ) : null}

      <Panel aria-labelledby="create-invite-heading" className="grid gap-4">
        <h2 id="create-invite-heading" className="tapjob-section-title">
          Create One-Time Invitation
        </h2>
        <form
          className="grid gap-3"
          onSubmit={(ev) => {
            void handleCreateInvitation(ev);
          }}
        >
          <div className="grid gap-1.5">
            <label htmlFor="invite-label" className="tapjob-label">
              Note <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <input
              id="invite-label"
              type="text"
              maxLength={120}
              value={label}
              onChange={(ev) => {
                setLabel(ev.target.value);
                setPendingCreateKey(nextOperationKey());
              }}
              className="min-h-[48px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2 text-[1rem] text-foreground"
            />
          </div>

          <div className="grid gap-1.5">
            <label htmlFor="invite-expiry" className="tapjob-label">
              Expires after
            </label>
            <select
              id="invite-expiry"
              value={expiresInHours}
              onChange={(ev) => {
                setExpiresInHours(Number(ev.target.value));
                setPendingCreateKey(nextOperationKey());
              }}
              className="min-h-[48px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2 text-[1rem] text-foreground"
            >
              <option value={24}>24 hours</option>
              <option value={168}>7 days</option>
              <option value={720}>30 days</option>
            </select>
          </div>

          {createError !== null ? (
            <Inset role="alert">
              <p className="tapjob-supporting text-destructive">{createError}</p>
            </Inset>
          ) : null}

          <Button type="submit" variant="primary" pending={creating}>
            Create one-time invitation
          </Button>
        </form>

        {lastCreatedUrl !== null ? (
          <Inset className="grid gap-2" data-testid="created-invitation-box">
            <p className="tapjob-label">One-time invitation link (shown once)</p>
            <p
              data-testid="created-invitation-url"
              className="break-all font-mono text-[0.875rem] text-foreground"
            >
              {lastCreatedUrl}
            </p>
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void handleCopyLink(lastCreatedUrl);
                }}
              >
                <span className="inline-flex items-center gap-2">
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  <span>Copy link</span>
                </span>
              </Button>
            </div>
          </Inset>
        ) : null}
      </Panel>

      {actionError !== null ? (
        <Inset role="alert">
          <p className="tapjob-supporting text-destructive">{actionError}</p>
        </Inset>
      ) : null}

      {loadError !== null ? (
        <Panel className="grid gap-3">
          <Inset role="alert">
            <p className="tapjob-supporting text-destructive">{loadError}</p>
          </Inset>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              void loadData();
            }}
          >
            Retry loading
          </Button>
        </Panel>
      ) : null}

      <Panel aria-labelledby="invitations-heading" className="grid gap-3 p-0 overflow-hidden">
        <div className="px-4 pt-4">
          <h2 id="invitations-heading" className="tapjob-section-title">
            Invitations
          </h2>
        </div>

        {loading ? (
          <p className="tapjob-supporting px-4 pb-4">Loading invitations…</p>
        ) : invitations.length === 0 ? (
          <p className="tapjob-supporting px-4 pb-4">
            No invitations yet. Create one above to admit a new participant.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {invitations.map((invite) => {
              const chip = invitationTone(invite.status);
              const confirming = confirmRevokeId === invite.id;
              return (
                <li key={invite.id} className="grid gap-2 px-4 py-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="grid gap-0.5 min-w-0">
                      <span className="tapjob-item-title break-words">
                        {invite.label ?? 'One-time invitation'}
                      </span>
                      <span className="tapjob-supporting tapjob-tabular">
                        Created {formatShortDate(invite.createdAt)} · Expires{' '}
                        {formatShortDate(invite.expiresAt)}
                      </span>
                      {invite.redeemedByDisplayName !== null ? (
                        <span className="tapjob-supporting">
                          Redeemed by {invite.redeemedByDisplayName} ({formatShortDate(invite.redeemedAt)})
                        </span>
                      ) : null}
                    </div>
                    <StatusChip tone={chip.tone} label={chip.label} />
                  </div>

                  {invite.status === 'active' ? (
                    confirming ? (
                      <Inset className="grid gap-2">
                        <p className="tapjob-supporting text-foreground">
                          Revoke this invitation? The link will stop working immediately.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            pending={revokingId === invite.id}
                            onClick={() => {
                              void handleRevoke(invite.id);
                            }}
                          >
                            Confirm revoke
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setConfirmRevokeId(null);
                            }}
                          >
                            Keep invitation
                          </Button>
                        </div>
                      </Inset>
                    ) : (
                      <div>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          onClick={() => {
                            setConfirmRevokeId(invite.id);
                          }}
                        >
                          Revoke
                        </Button>
                      </div>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel aria-labelledby="accounts-heading" className="grid gap-3 p-0 overflow-hidden">
        <div className="px-4 pt-4">
          <h2 id="accounts-heading" className="tapjob-section-title">
            Accounts
          </h2>
        </div>

        {loading ? (
          <p className="tapjob-supporting px-4 pb-4">Loading accounts…</p>
        ) : (
          <ul className="divide-y divide-border">
            {accounts.map((account) => {
              const isSelf = account.participantId === selfParticipantId;
              const nextStatus: AccountStatus =
                account.status === 'active' ? 'disabled' : 'active';
              const confirming =
                confirmStatusChange?.participantId === account.participantId &&
                confirmStatusChange.nextStatus === nextStatus;

              return (
                <li key={account.participantId} className="grid gap-2 px-4 py-3.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="grid gap-0.5 min-w-0">
                      <span className="tapjob-item-title break-words">
                        {account.displayName}
                        {isSelf ? ' (you)' : ''}
                      </span>
                      <span className="tapjob-supporting break-all">{account.email}</span>
                      <span className="tapjob-supporting tapjob-tabular">
                        Role: {account.role === 'operator' ? 'Operator' : 'Participant'} · Last
                        sign-in: {formatShortDate(account.lastSignInAt)}
                      </span>
                    </div>
                    <StatusChip
                      tone={account.status === 'active' ? 'ok' : 'error'}
                      label={account.status === 'active' ? 'Active' : 'Disabled'}
                    />
                  </div>

                  {!isSelf ? (
                    confirming ? (
                      <Inset className="grid gap-2">
                        <p className="tapjob-supporting text-foreground">
                          {nextStatus === 'disabled'
                            ? `Disable ${account.displayName}? Their active web sessions will end immediately.`
                            : `Reactivate ${account.displayName}? They will be able to sign in with Google again.`}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant={nextStatus === 'disabled' ? 'destructive' : 'outline'}
                            size="sm"
                            pending={updatingAccountId === account.participantId}
                            onClick={() => {
                              void handleToggleAccountStatus(account.participantId, nextStatus);
                            }}
                          >
                            {nextStatus === 'disabled' ? 'Confirm disable' : 'Confirm reactivate'}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setConfirmStatusChange(null);
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </Inset>
                    ) : (
                      <div>
                        <Button
                          type="button"
                          variant={account.status === 'active' ? 'destructive' : 'outline'}
                          size="sm"
                          onClick={() => {
                            setConfirmStatusChange({
                              participantId: account.participantId,
                              nextStatus,
                            });
                          }}
                        >
                          {account.status === 'active' ? 'Disable account' : 'Reactivate account'}
                        </Button>
                      </div>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}

export function OperatorAdminScreen() {
  return (
    <RequireAuth requireOperator>
      <OperatorAdminContent />
    </RequireAuth>
  );
}
