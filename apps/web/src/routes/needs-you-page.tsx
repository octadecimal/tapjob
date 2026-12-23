import { Link } from '@tanstack/react-router';
import {
  parseOperationKey,
  type DashboardOverviewResponse,
  type NeedsYouItem,
  type NeedsYouResolution,
} from '@tapjob/shared';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  Copy,
  MessageSquare,
  Pencil,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DashboardApiError,
  fetchDashboardOverview,
  resolveNeedsYouItem,
} from '../api/dashboard';
import { AppShell } from '../components/shell/app-shell';
import { Button } from '../components/ui/button';
import { Inset, Panel } from '../components/ui/panel';
import { TapTargetIcon } from '../components/ui/record-status-chip';
import { formatTimestamp } from '../lib/format-time';
import { setNeedsYouBadgeCount } from '../state/dashboard-store';
import { showToast } from '../state/ui-store';

type ReadbackResult =
  | { readonly ok: true; readonly data: DashboardOverviewResponse }
  | { readonly ok: false; readonly message: string };

interface PageNotice {
  readonly tone: 'info' | 'error';
  readonly message: string;
}

interface DraftState {
  readonly answerText: string;
  readonly dontSave: boolean;
  readonly validationError: string | null;
  readonly submitError: string | null;
  readonly pendingResolution: NeedsYouResolution | null;
  readonly readbackBlocked: boolean;
  readonly readbackPending: boolean;
}

function createOperationKey(recordId: string, revision: number, resolution: string): string {
  const randomSuffix = Math.random().toString(36).slice(2, 10);
  return `op_ui_${recordId}_r${String(revision)}_${resolution}_${randomSuffix}`.slice(0, 120);
}

function NeedsYouCard({
  item,
  onRefresh,
  onOutcomeNotice,
}: {
  readonly item: NeedsYouItem;
  readonly onRefresh: () => Promise<ReadbackResult>;
  readonly onOutcomeNotice: (notice: PageNotice) => void;
}) {
  const [draft, setDraft] = useState<DraftState>({
    answerText: '',
    dontSave: false,
    validationError: null,
    submitError: null,
    pendingResolution: null,
    readbackBlocked: false,
    readbackPending: false,
  });
  const submittingRef = useRef(false);
  // Keep one stable operationKey per (revision, resolution) so retrying an
  // uncertain network/5xx write replays idempotently instead of duplicating.
  const opKeysRef = useRef<Map<string, string>>(new Map());

  const getOrCreateOperationKey = (revision: number, resolution: NeedsYouResolution): string => {
    const slot = `${String(revision)}:${resolution}`;
    const existing = opKeysRef.current.get(slot);
    if (existing !== undefined) {
      return existing;
    }
    const created = createOperationKey(item.recordId, revision, resolution);
    opKeysRef.current.set(slot, created);
    return created;
  };

  const retryReadback = async () => {
    if (submittingRef.current || draft.readbackPending) {
      return;
    }
    setDraft((prev) => ({ ...prev, readbackPending: true }));
    const readback = await onRefresh();
    if (!readback.ok) {
      setDraft((prev) => ({
        ...prev,
        readbackPending: false,
        readbackBlocked: true,
        submitError: `Still unable to check the latest status (${readback.message}). Your draft is kept; check status before retrying.`,
      }));
      return;
    }

    const stillPresent = readback.data.needsYou.some((entry) => entry.recordId === item.recordId);
    if (!stillPresent) {
      onOutcomeNotice({
        tone: 'info',
        message: `${item.title} at ${item.employer} is no longer waiting in Needs You. Its latest status was loaded from the server.`,
      });
      return;
    }

    setDraft((prev) => ({
      ...prev,
      readbackPending: false,
      readbackBlocked: false,
      submitError: 'Loaded the latest status from the server. Review it before trying again.',
    }));
  };

  const submitResolution = async (resolution: NeedsYouResolution) => {
    if (submittingRef.current || draft.readbackBlocked) {
      return;
    }

    if (resolution === 'answer_provided' && draft.answerText.trim().length === 0) {
      setDraft((prev) => ({
        ...prev,
        validationError: 'Type your answer.',
        submitError: null,
      }));
      return;
    }

    const expectedRevision = item.revision;
    const operationKey = getOrCreateOperationKey(expectedRevision, resolution);
    const isReusableSavedAnswer =
      item.answerMeaningKey !== undefined && item.answerMeaningKey !== null;
    const saveAnswer = !isReusableSavedAnswer
      ? false
      : item.supportsOneOffAnswer === false
        ? true
        : !draft.dontSave;
    const expectedAnswerRevision =
      isReusableSavedAnswer && item.answerRevision !== undefined && item.answerRevision !== null
        ? item.answerRevision
        : undefined;

    submittingRef.current = true;
    setDraft((prev) => ({
      ...prev,
      validationError: null,
      submitError: null,
      pendingResolution: resolution,
    }));

    try {
      await resolveNeedsYouItem(item.recordId, {
        expectedRevision,
        operationKey: parseOperationKey(operationKey),
        resolution,
        ...(resolution === 'answer_provided'
          ? {
              answerText: draft.answerText.trim(),
              saveAnswer,
              ...(expectedAnswerRevision !== undefined ? { expectedAnswerRevision } : {}),
            }
          : {}),
      });
      if (resolution === 'answer_provided') {
        showToast(
          !isReusableSavedAnswer
            ? 'Answer applied for this attempt. Not saved to Saved Answers.'
            : saveAnswer
              ? 'Answer saved.'
              : 'Answer used once. Not saved.',
        );
      } else if (resolution === 'return_to_openings') {
        showToast('Returned to Openings.');
      } else {
        showToast('Marked ready to continue.');
      }
      const postRefresh = await onRefresh();
      if (!postRefresh.ok) {
        onOutcomeNotice({
          tone: 'error',
          message: `Your update saved, but the list could not refresh (${postRefresh.message}). Use Try again to reload.`,
        });
      }
    } catch (error) {
      if (error instanceof DashboardApiError && error.status === 401) {
        return;
      }
      if (error instanceof DashboardApiError && error.status === 403) {
        if (error.code === 'CSRF_REFRESHED') {
          setDraft((prev) => ({
            ...prev,
            readbackBlocked: false,
            submitError:
              'Your security token was refreshed. Your draft is still here — review and try again.',
          }));
          return;
        }
        setDraft((prev) => ({
          ...prev,
          readbackBlocked: false,
          submitError: `This action was blocked (${error.message}). Refreshing your security token did not clear it.`,
        }));
        return;
      }

      const isConflict = error instanceof DashboardApiError && error.status === 409;
      const baseMessage =
        error instanceof Error ? error.message : 'Could not confirm whether your update saved.';

      // After a conflict or uncertain response, read back the latest server
      // state explicitly before allowing any resubmission.
      const readback = await onRefresh();
      if (!readback.ok) {
        setDraft((prev) => ({
          ...prev,
          readbackBlocked: true,
          submitError: `${baseMessage} Could not read back the latest status (${readback.message}). Check latest status before trying again.`,
        }));
      } else {
        const stillPresent = readback.data.needsYou.some(
          (entry) => entry.recordId === item.recordId,
        );
        if (!stillPresent) {
          onOutcomeNotice({
            tone: 'info',
            message: `${item.title} at ${item.employer} is no longer waiting in Needs You. Its latest status was loaded from the server.`,
          });
        } else {
          setDraft((prev) => ({
            ...prev,
            readbackBlocked: false,
            submitError: isConflict
              ? `${baseMessage} We loaded the latest status — review it before trying again.`
              : `${baseMessage} This item is still waiting on the server. Review it before trying again.`,
          }));
        }
      }
    } finally {
      submittingRef.current = false;
      setDraft((prev) => ({
        ...prev,
        pendingResolution: null,
      }));
    }
  };

  const copyPrompt = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied.');
    } catch {
      showToast('Copy unavailable in this browser.');
    }
  };

  const isPending = draft.pendingResolution !== null;
  const mutationsDisabled = isPending || draft.readbackBlocked;

  return (
    <Panel className="grid gap-4" data-testid={`needs-you-card-${item.recordId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
          {item.whereToContinue === 'here' ? (
            <>
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Answer here</span>
            </>
          ) : (
            <>
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Do this in ChatGPT</span>
            </>
          )}
        </span>
        <span className="tapjob-supporting tapjob-tabular text-[0.75rem] [overflow-wrap:anywhere]">
          Ref: {item.recordId} · Rev {item.revision}
        </span>
      </div>

      {item.status === 'ready_for_review' ? (
        <p className="flex items-center gap-2 font-semibold text-foreground">
          <TapTargetIcon className="h-5 w-5 text-warning" />
          <span>Waiting for your review before simulation</span>
        </p>
      ) : null}

      <div className="grid gap-1 min-w-0">
        <p className="[overflow-wrap:anywhere]">
          <strong className="font-semibold">{item.title}</strong> at {item.employer}
        </p>
        <p className="tapjob-supporting [overflow-wrap:anywhere]">{item.detail}</p>
        <p className="tapjob-supporting tapjob-tabular text-[0.75rem]">
          Last checked {formatTimestamp(item.lastCheckedAt)}
          {item.isStale ? ' · May be out of date' : ''}
        </p>
      </div>

      {item.canResolveInline && item.questionPrompt !== null ? (
        <form
          className="grid gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submitResolution('answer_provided');
          }}
        >
          <div className="grid gap-1.5">
            <label htmlFor={`answer-${item.recordId}`} className="tapjob-label">
              {item.questionPrompt}
            </label>
            <input
              id={`answer-${item.recordId}`}
              type="text"
              value={draft.answerText}
              disabled={mutationsDisabled}
              onChange={(event) => {
                const value = event.target.value;
                setDraft((prev) => ({
                  ...prev,
                  answerText: value,
                  validationError: null,
                }));
              }}
              aria-invalid={draft.validationError !== null ? true : undefined}
              className="min-h-[48px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2.5 text-[1rem] text-foreground disabled:opacity-60"
            />
            {draft.validationError !== null ? (
              <p role="alert" className="flex items-center gap-1.5 text-[0.875rem] text-destructive">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{draft.validationError}</span>
              </p>
            ) : null}
          </div>

          {item.answerMeaningKey === null || item.answerMeaningKey === undefined ? (
            <p className="tapjob-supporting" data-testid={`needs-you-attempt-only-notice-${item.recordId}`}>
              Used only for this practice form attempt in memory — not saved in Saved Answers.
            </p>
          ) : item.supportsOneOffAnswer === false ? (
            <div className="grid gap-1.5" data-testid={`needs-you-save-notice-${item.recordId}`}>
              {item.hasExistingSavedAnswer === true ? (
                <p className="tapjob-supporting text-foreground">
                  You already have a saved answer for this question. Saving here replaces it in{' '}
                  <Link
                    to="/answers/$meaningKey"
                    params={{ meaningKey: item.answerMeaningKey }}
                    className="font-semibold text-link underline"
                  >
                    Saved Answers
                  </Link>
                  .
                </p>
              ) : null}
              <p className="tapjob-supporting">
                {item.hasExistingSavedAnswer === true
                  ? 'Answering once without replacing your saved answer is not available until live form filling is connected.'
                  : 'Saving here keeps this answer in Saved Answers so Tapjob can reuse it. Answering once without saving is not available until live form filling is connected.'}
              </p>
            </div>
          ) : (
            <label className="flex items-start gap-3 min-h-[48px] rounded-[12px] border-[1.5px] border-border-strong bg-card p-3.5 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.dontSave}
                disabled={mutationsDisabled}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setDraft((prev) => ({ ...prev, dontSave: checked }));
                }}
                className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--link)]"
              />
              <span className="grid gap-0.5">
                <span className="font-semibold">Don’t save this answer</span>
                <span className="tapjob-supporting">
                  Use it only for this application without keeping it in Saved Answers.
                </span>
              </span>
            </label>
          )}

          {draft.submitError !== null ? (
            <Inset role="alert" className="grid gap-2" data-testid={`needs-you-card-error-${item.recordId}`}>
              <p className="text-[0.875rem] font-semibold text-destructive">
                {draft.submitError}
              </p>
              {draft.readbackBlocked ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    pending={draft.readbackPending}
                    data-testid="needs-you-check-latest"
                    onClick={() => {
                      void retryReadback();
                    }}
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    <span>Check latest status</span>
                  </Button>
                </div>
              ) : null}
            </Inset>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant="primary"
              pending={draft.pendingResolution === 'answer_provided'}
              disabled={mutationsDisabled}
              className="sm:w-auto"
            >
              {item.answerMeaningKey === null || item.answerMeaningKey === undefined
                ? 'Continue with answer'
                : draft.dontSave
                  ? 'Use once'
                  : 'Save answer'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              pending={draft.pendingResolution === 'return_to_openings'}
              disabled={mutationsDisabled}
              onClick={() => {
                void submitResolution('return_to_openings');
              }}
            >
              Return to Openings
            </Button>
            <Button asChild variant="text" size="sm">
              <Link to="/applications/$recordId" params={{ recordId: item.recordId }}>
                See details
              </Link>
            </Button>
          </div>
        </form>
      ) : (
        <div className="grid gap-3">
          {item.questionPrompt !== null && item.inlineUnavailableReason !== null ? (
            <Inset className="grid gap-1" data-testid={`needs-you-question-open-${item.recordId}`}>
              <p className="tapjob-label">Question waiting for your answer</p>
              <p className="font-semibold [overflow-wrap:anywhere]">“{item.questionPrompt}”</p>
              <p className="tapjob-supporting">{item.inlineUnavailableReason}</p>
            </Inset>
          ) : null}

          {item.handoffPrompt !== null ? (
            <Inset className="grid gap-2.5">
              <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
                <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Say this in ChatGPT</span>
              </span>
              <blockquote className="font-semibold [overflow-wrap:anywhere]">
                “{item.handoffPrompt}”
              </blockquote>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void copyPrompt(item.handoffPrompt ?? '');
                  }}
                >
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  <span>Copy</span>
                </Button>
              </div>
            </Inset>
          ) : null}

          {draft.submitError !== null ? (
            <Inset role="alert" className="grid gap-2" data-testid={`needs-you-card-error-${item.recordId}`}>
              <p className="text-[0.875rem] font-semibold text-destructive">{draft.submitError}</p>
              {draft.readbackBlocked ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    pending={draft.readbackPending}
                    data-testid="needs-you-check-latest"
                    onClick={() => {
                      void retryReadback();
                    }}
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    <span>Check latest status</span>
                  </Button>
                </div>
              ) : null}
            </Inset>
          ) : null}

          <div className="flex flex-wrap gap-2">
            {item.status === 'ready_for_review' ? (
              <Button asChild variant="primary" size="sm">
                <Link to="/applications/$recordId/review" params={{ recordId: item.recordId }}>
                  Review &amp; complete simulation
                </Link>
              </Button>
            ) : item.canRestartForm === true ? (
              <Button asChild variant="primary" size="sm">
                <Link to="/applications/$recordId/review" params={{ recordId: item.recordId }}>
                  Restart in Form Review
                </Link>
              </Button>
            ) : item.whereToContinue === 'here' ? (
              <Button asChild variant="primary" size="sm">
                <Link to="/applications/$recordId/review" params={{ recordId: item.recordId }}>
                  Open form review
                </Link>
              </Button>
            ) : null}
            {item.status === 'needs_you' &&
            item.questionPrompt === null &&
            item.whereToContinue === 'chatgpt' &&
            item.canMarkReady !== false ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                pending={draft.pendingResolution === 'continue_in_chatgpt'}
                disabled={mutationsDisabled}
                onClick={() => {
                  void submitResolution('continue_in_chatgpt');
                }}
              >
                Mark ready to continue
              </Button>
            ) : null}
            {item.canReturnToOpenings !== false ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                pending={draft.pendingResolution === 'return_to_openings'}
                disabled={mutationsDisabled}
                onClick={() => {
                  void submitResolution('return_to_openings');
                }}
              >
                Return to Openings
              </Button>
            ) : (
              <Button asChild variant="outline" size="sm">
                <Link to="/openings" search={{ filter: 'all' }}>
                  Back to Openings
                </Link>
              </Button>
            )}
            <Button asChild variant="text" size="sm">
              <Link to="/applications/$recordId" params={{ recordId: item.recordId }}>
                See details
              </Link>
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
}

export function NeedsYouPage() {
  const [data, setData] = useState<DashboardOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pageNotice, setPageNotice] = useState<PageNotice | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async (): Promise<ReadbackResult> => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setLoading(true);
    setError(null);
    try {
      const overview = await fetchDashboardOverview();
      if (seq !== requestSeqRef.current) {
        return { ok: true, data: overview };
      }
      setNeedsYouBadgeCount(overview.summary.needsYou);
      setData(overview);
      return { ok: true, data: overview };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to load Needs You right now.';
      if (seq === requestSeqRef.current) {
        setError(message);
      }
      return { ok: false, message };
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;

    void fetchDashboardOverview(controller.signal)
      .then((overview) => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return;
        }
        setNeedsYouBadgeCount(overview.summary.needsYou);
        setData(overview);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Unable to load Needs You right now.');
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, []);

  return (
    <AppShell activeSection="applications">
      <Link
        to="/applications"
        search={{ group: 'all' }}
        className="inline-flex items-center gap-1 min-h-[44px] w-fit font-semibold text-link no-underline hover:underline -mt-2 -mb-1"
      >
        <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        <span>Applications</span>
      </Link>

      <header className="grid gap-1">
        <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
          Needs You
        </h1>
        <p className="tapjob-supporting">
          Each of these waits for you. Everything else keeps moving.
        </p>
      </header>

      {pageNotice !== null ? (
        <Panel
          role={pageNotice.tone === 'error' ? 'alert' : 'status'}
          className="flex items-start gap-2.5"
          data-testid="needs-you-page-notice"
        >
          {pageNotice.tone === 'error' ? (
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
          )}
          <p className="tapjob-supporting text-foreground [overflow-wrap:anywhere]">
            {pageNotice.message}
          </p>
        </Panel>
      ) : null}

      {error !== null ? (
        <Panel role="alert" className="grid gap-3">
          <p className="tapjob-item-title text-destructive">Could not load Needs You</p>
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

      {data === null && loading ? (
        <Panel aria-busy="true" className="grid gap-3">
          <div className="h-5 w-36 rounded bg-muted" />
          <div className="h-24 w-full rounded-[10px] bg-muted" />
        </Panel>
      ) : null}

      {data?.needsYou.length === 0 ? (
        <Panel className="grid gap-3" data-testid="needs-you-empty">
          <p className="tapjob-item-title">Nothing needs you right now</p>
          <p className="tapjob-supporting">
            When an application pauses for a question or waits for your review, it shows up here.
          </p>
          <div>
            <Button asChild variant="outline" size="sm">
              <Link to="/applications" search={{ group: 'all' }}>
                See Your Applications
              </Link>
            </Button>
          </div>
        </Panel>
      ) : null}

      {data !== null && data.needsYou.length > 0 ? (
        <ul className="grid gap-4" data-testid="needs-you-list">
          {data.needsYou.map((item) => (
            <li key={item.recordId}>
              <NeedsYouCard item={item} onRefresh={load} onOutcomeNotice={setPageNotice} />
            </li>
          ))}
        </ul>
      ) : null}
    </AppShell>
  );
}
