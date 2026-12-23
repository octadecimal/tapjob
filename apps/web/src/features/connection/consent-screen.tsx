import type { ConsentPreviewResponse } from '@tapjob/shared';
import { Check, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { getSessionCsrfToken, IdentityEntryShell, RequireAuth } from '../identity';
import { fetchConsentPreview, submitConsentDecisionRequest } from './api';

function readResumeParamFromLocation(): string {
  const params = new URLSearchParams(window.location.search);
  return (params.get('resume') ?? '').trim();
}

function ConsentScreenContent() {
  const [resumeId] = useState<string>(() => readResumeParamFromLocation());
  const [preview, setPreview] = useState<ConsentPreviewResponse | null>(null);
  const [loading, setLoading] = useState(() => readResumeParamFromLocation().length > 0);
  const [submitting, setSubmitting] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(() =>
    readResumeParamFromLocation().length === 0
      ? 'No authorization request was found. Start connecting again from ChatGPT.'
      : null,
  );

  const loadPreview = useCallback(async () => {
    if (resumeId.length === 0) {
      setError('No authorization request was found. Start connecting again from ChatGPT.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await fetchConsentPreview(resumeId);
      setPreview(next);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'This authorization request has expired or is no longer valid.',
      );
    } finally {
      setLoading(false);
    }
  }, [resumeId]);

  useEffect(() => {
    if (resumeId.length === 0) {
      return;
    }
    let cancelled = false;
    fetchConsentPreview(resumeId)
      .then((next) => {
        if (!cancelled) {
          setPreview(next);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'This authorization request has expired or is no longer valid.',
          );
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
  }, [resumeId]);

  async function handleDecision(decision: 'allow' | 'deny') {
    const csrf = getSessionCsrfToken();
    if (csrf === null) {
      setError('Your sign-in session expired. Refresh this page to sign in again.');
      return;
    }
    setSubmitting(decision);
    setError(null);
    try {
      const result = await submitConsentDecisionRequest(resumeId, decision, csrf);
      window.location.assign(result.redirectUrl);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not save your decision right now. Please try again.',
      );
      setSubmitting(null);
    }
  }

  return (
    <main
      className="mx-auto w-full max-w-[40rem] px-4 pt-5"
      style={{ paddingBottom: 'calc(40px + env(safe-area-inset-bottom))' }}
    >
      <IdentityEntryShell
        footer={
          preview !== null ? (
            <div className="grid gap-2">
              <Button
                type="button"
                variant="primary"
                pending={submitting === 'allow'}
                disabled={submitting !== null}
                onClick={() => {
                  void handleDecision('allow');
                }}
              >
                Allow access
              </Button>
              <Button
                type="button"
                variant="outline"
                pending={submitting === 'deny'}
                disabled={submitting !== null}
                onClick={() => {
                  void handleDecision('deny');
                }}
              >
                Deny
              </Button>
            </div>
          ) : (
            <Button asChild variant="outline">
              <a href="/connect" className="!text-foreground no-underline">
                Back to Connect ChatGPT
              </a>
            </Button>
          )
        }
      >
        {loading ? (
          <Panel aria-busy="true" className="grid gap-2">
            <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
              Checking connection request…
            </h1>
            <p className="tapjob-supporting">
              Verifying the private connection details for your account.
            </p>
          </Panel>
        ) : null}

        {!loading && error !== null ? (
          <div className="grid gap-4">
            <div className="grid gap-2">
              <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                Authorization Request Unavailable
              </h1>
              <Inset role="alert" className="grid gap-2">
                <p className="tapjob-label text-destructive">{error}</p>
              </Inset>
            </div>
            {resumeId.length > 0 ? (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void loadPreview();
                  }}
                >
                  Try again
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {!loading && preview !== null ? (
          <div className="grid gap-4">
            <div className="grid gap-2">
              <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                Allow {preview.clientName} to connect?
              </h1>
              <p>
                This connects <strong>{preview.clientName}</strong> to your private Tapjob account
                only.
              </p>
            </div>

            <Inset className="grid gap-1">
              <span className="tapjob-label">Signed in as</span>
              <p className="font-semibold text-foreground">{preview.participantDisplayName}</p>
              <p className="tapjob-supporting">{preview.participantEmail}</p>
            </Inset>

            <Panel className="grid gap-3">
              <h2 className="tapjob-item-title">What {preview.clientName} can do</h2>
              <ul className="grid gap-2.5">
                {preview.scopes.map((item) => (
                  <li key={item.scope} className="flex items-start gap-2.5">
                    <Check className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
                    <div className="grid gap-0.5">
                      <span className="font-semibold text-foreground">{item.title}</span>
                      <span className="tapjob-supporting">{item.description}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>

            <Inset className="grid gap-1" data-testid="consent-validated-destination">
              <span className="tapjob-label">Returns to verified callback</span>
              <code className="break-all text-[0.875rem] text-foreground">
                {preview.redirectUri}
              </code>
            </Inset>

            <Inset className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
              <p className="tapjob-supporting">
                Nothing is sent to an employer without your approval in Tapjob. You can disconnect
                this link at any time.
              </p>
            </Inset>
          </div>
        ) : null}
      </IdentityEntryShell>
    </main>
  );
}

export function ConsentScreen() {
  return (
    <RequireAuth>
      <ConsentScreenContent />
    </RequireAuth>
  );
}
