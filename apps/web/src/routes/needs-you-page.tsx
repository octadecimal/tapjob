import { Link } from '@tanstack/react-router';
import {
  parseOperationKey,
  type DashboardOverviewResponse,
  type NeedsYouItem,
  type NeedsYouResolution,
} from '@tapjob/shared';
import {
  AlertCircle,
  ChevronLeft,
  Copy,
  MessageSquare,
  Pencil,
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

interface DraftState {
  readonly answerText: string;
  readonly dontSave: boolean;
  readonly validationError: string | null;
  readonly submitError: string | null;
  readonly pendingResolution: NeedsYouResolution | null;
}

function createOperationKey(recordId: string, revision: number, resolution: string): string {
  const randomSuffix = Math.random().toString(36).slice(2, 10);
  return `op_ui_${recordId}_r${String(revision)}_${resolution}_${randomSuffix}`.slice(0, 120);
}

function NeedsYouCard({
  item,
  onRefresh,
}: {
  readonly item: NeedsYouItem;
  readonly onRefresh: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<DraftState>({
    answerText: '',
    dontSave: false,
    validationError: null,
    submitError: null,
    pendingResolution: null,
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

  const submitResolution = async (resolution: NeedsYouResolution) => {
    if (submittingRef.current) {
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
          ? { answerText: draft.answerText.trim(), saveAnswer: !draft.dontSave }
          : {}),
      });
      if (resolution === 'answer_provided') {
        showToast(draft.dontSave ? 'Answer used once. Not saved.' : 'Answer saved.');
      } else if (resolution === 'return_to_openings') {
        showToast('Returned to Openings.');
      } else {
        showToast('Marked ready to continue.');
      }
      await onRefresh();
    } catch (error) {
      const isConflict = error instanceof DashboardApiError && error.status === 409;
      const baseMessage =
        error instanceof Error ? error.message : 'Could not confirm whether your update saved.';

      // After a conflict or uncertain response, read back the latest server
      // state before offering a retry; never silently retry a mutation.
      try {
        await onRefresh();
      } catch {
        // Keep the error visible even if readback fails
      }

      setDraft((prev) => ({
        ...prev,
        submitError: isConflict
          ? `${baseMessage} We refreshed the latest status — check it before trying again.`
          : `${baseMessage} Your draft is still here. Check the latest status before trying again.`,
      }));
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
        <span className="tapjob-supporting tapjob-tabular text-[0.75rem]">
          Ref: {item.recordId} · Rev {item.revision}
        </span>
      </div>

      {item.status === 'ready_for_review' ? (
        <p className="flex items-center gap-2 font-semibold text-foreground">
          <TapTargetIcon className="h-5 w-5 text-warning" />
          <span>Waiting for your review before simulation</span>
        </p>
      ) : null}

      <div className="grid gap-1">
        <p className="break-words">
          <strong className="font-semibold">{item.title}</strong> at {item.employer}
        </p>
        <p className="tapjob-supporting break-words">{item.detail}</p>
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
              onChange={(event) => {
                const value = event.target.value;
                setDraft((prev) => ({
                  ...prev,
                  answerText: value,
                  validationError: null,
                }));
              }}
              aria-invalid={draft.validationError !== null ? true : undefined}
              className="min-h-[48px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2.5 text-[1rem] text-foreground"
            />
            {draft.validationError !== null ? (
              <p role="alert" className="flex items-center gap-1.5 text-[0.875rem] text-destructive">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{draft.validationError}</span>
              </p>
            ) : null}
          </div>

          <label className="flex items-start gap-3 min-h-[48px] rounded-[12px] border-[1.5px] border-border-strong bg-card p-3.5 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.dontSave}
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

          {draft.submitError !== null ? (
            <Inset role="alert" className="grid gap-1">
              <p className="text-[0.875rem] font-semibold text-destructive">
                {draft.submitError}
              </p>
            </Inset>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant="primary"
              pending={draft.pendingResolution === 'answer_provided'}
              disabled={isPending}
              className="sm:w-auto"
            >
              Save answer
            </Button>
            <Button asChild variant="outline" size="sm">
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
              <p className="font-semibold break-words">“{item.questionPrompt}”</p>
              <p className="tapjob-supporting">{item.inlineUnavailableReason}</p>
            </Inset>
          ) : null}

          {item.handoffPrompt !== null ? (
            <Inset className="grid gap-2.5">
              <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
                <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Say this in ChatGPT</span>
              </span>
              <blockquote className="font-semibold break-words">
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
            <Inset role="alert">
              <p className="text-[0.875rem] font-semibold text-destructive">{draft.submitError}</p>
            </Inset>
          ) : null}

          <div className="flex flex-wrap gap-2">
            {item.status === 'needs_you' && item.questionPrompt === null ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                pending={draft.pendingResolution === 'continue_in_chatgpt'}
                disabled={isPending}
                onClick={() => {
                  void submitResolution('continue_in_chatgpt');
                }}
              >
                Mark ready to continue
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              pending={draft.pendingResolution === 'return_to_openings'}
              disabled={isPending}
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
        </div>
      )}
    </Panel>
  );
}

export function NeedsYouPage() {
  const [data, setData] = useState<DashboardOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setLoading(true);
    setError(null);
    try {
      const overview = await fetchDashboardOverview();
      if (seq !== requestSeqRef.current) {
        return;
      }
      setNeedsYouBadgeCount(overview.summary.needsYou);
      setData(overview);
    } catch (err) {
      if (seq !== requestSeqRef.current) {
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to load Needs You right now.');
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
              <NeedsYouCard item={item} onRefresh={load} />
            </li>
          ))}
        </ul>
      ) : null}
    </AppShell>
  );
}
