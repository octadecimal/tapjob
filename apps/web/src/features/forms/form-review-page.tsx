import { Link } from '@tanstack/react-router';
import {
  FORM_ORDINARY_FIELD_NAMES,
  type FormAttemptView,
  type FormOrdinaryFieldName,
  type FormPauseReason,
  type OperationKey,
  type RecordFormStatusResponse,
  type RecordId,
  type SnapshotId,
} from '@tapjob/shared';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  Copy,
  ExternalLink,
  FileText,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { RecordStatusChip, TapTargetIcon } from '../../components/ui/record-status-chip';
import { StatusChip } from '../../components/ui/status-chip';
import { formatTimestamp } from '../../lib/format-time';
import { showToast } from '../../state/ui-store';
import {
  cancelFormAttemptApi,
  completeSimulationApi,
  createFormsOperationKey,
  fetchRecordFormStatusApi,
  FormsApiError,
  getAttemptOriginalPdfUrl,
  pauseFormAttemptApi,
  restartFormAttemptApi,
  resumeFormAttemptApi,
  startFormAttemptApi,
  verifyFormReceiptApi,
} from './api';

const FIELD_LABELS: Readonly<Record<FormOrdinaryFieldName, string>> = {
  fullName: 'Full name',
  email: 'Email',
  phone: 'Phone',
  location: 'Location',
  workAuthorization: 'Work authorization',
  saturdayAvailability: 'Saturday availability',
};

function pauseHeadline(reason: FormPauseReason | null): string {
  switch (reason) {
    case 'missing_ordinary_answer':
      return 'Paused for your answer';
    case 'pdf_unavailable':
    case 'pdf_transfer_unverified':
      return 'Attach your résumé PDF in ChatGPT';
    case 'pdf_limit_exceeded':
      return 'Saved résumé exceeds receiver 2 MiB limit';
    case 'browser_unavailable':
      return 'Paused — browser unavailable';
    case 'receiver_unavailable':
      return 'Paused — controlled receiver unavailable';
    case 'unknown_outcome':
      return 'Paused — outcome unknown until inspected';
    case 'unresolved_unknown_outcome':
      return 'Outcome unresolved after receiver reset';
    case 'verification_mismatch':
      return 'Paused — received form did not match';
    case 'forged_receipt':
      return 'Paused — receipt did not match receiver';
    case 'posting_changed':
      return 'Stopped — opening changed';
    case 'posting_closed':
      return 'Stopped — opening closed';
    case 'answer_changed':
      return 'Review invalidated — saved answer changed';
    case 'profile_stale':
      return 'Review invalidated — profile changed';
    case 'attempt_expired':
      return 'Attempt expired';
    case 'unexpected_destination':
      return 'Stopped — unexpected form destination';
    case 'unexpected_question':
      return 'Paused — unexpected form question';
    case null:
      return 'Paused and waiting for you';
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface FormReviewPageProps {
  readonly recordId: RecordId;
  readonly snapshotId?: SnapshotId;
  readonly snapshotVersion?: number;
}

export function FormReviewPage({
  recordId,
  snapshotId,
  snapshotVersion,
}: FormReviewPageProps) {
  const [data, setData] = useState<RecordFormStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Start / restart ordinary inputs (empty by default; never prefilled with synthetic values)
  const [phoneDraft, setPhoneDraft] = useState('');
  const [workAuthDraft, setWorkAuthDraft] = useState('');
  const [saturdayDraft, setSaturdayDraft] = useState('');
  const [dontSaveSaturday, setDontSaveSaturday] = useState(false);

  // Inline paused-question answer draft
  const [resumeAnswerDraft, setResumeAnswerDraft] = useState('');
  const [resumeDontSave, setResumeDontSave] = useState(false);
  const [resumeValidationError, setResumeValidationError] = useState<string | null>(null);

  // Manual receipt verification input (for awaiting_submission)
  const [receiptIdDraft, setReceiptIdDraft] = useState('');
  const [receiptValidationError, setReceiptValidationError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  // Keep one stable operationKey per (attemptId, revision, action, contentHash) for double-tap replay safety
  const stableOpKeysRef = useRef<Map<string, OperationKey>>(new Map());

  const getStableOpKey = (slot: string, prefix: string): OperationKey => {
    const existing = stableOpKeysRef.current.get(slot);
    if (existing !== undefined) {
      return existing;
    }
    const created = createFormsOperationKey(prefix);
    stableOpKeysRef.current.set(slot, created);
    return created;
  };

  const load = useCallback(async () => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    setLoading(true);
    setLoadError(null);
    try {
      const status = await fetchRecordFormStatusApi(recordId);
      if (seq !== requestSeqRef.current) {
        return;
      }
      setData(status);
    } catch (error) {
      if (seq !== requestSeqRef.current) {
        return;
      }
      setLoadError(
        error instanceof Error ? error.message : 'Unable to load form review status right now.',
      );
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [recordId]);

  useEffect(() => {
    const controller = new AbortController();
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;

    void fetchRecordFormStatusApi(recordId, controller.signal)
      .then((status) => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return;
        }
        setData(status);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || seq !== requestSeqRef.current) {
          return;
        }
        setLoadError(
          error instanceof Error ? error.message : 'Unable to load form review status right now.',
        );
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [recordId]);

  const copyText = (text: string, confirmation = 'Copied.') => {
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(text).catch(() => undefined);
    }
    showToast(confirmation);
  };

  const handleActionError = async (error: unknown, refreshOnConflict = true) => {
    if (error instanceof FormsApiError && error.status === 401) {
      return;
    }
    setActionError(
      error instanceof Error ? error.message : 'Could not complete that action. Try again.',
    );
    if (
      refreshOnConflict &&
      (!(error instanceof FormsApiError) || error.code !== 'CSRF_REFRESHED')
    ) {
      await load();
    }
  };

  const handleStartFromSnapshot = async () => {
    if (snapshotId === undefined || snapshotVersion === undefined || busyAction !== null) {
      return;
    }
    setBusyAction('start');
    setActionError(null);
    try {
      const opKey = getStableOpKey(
        `start:${recordId}:${snapshotId}:${String(snapshotVersion)}`,
        'ui_fstart',
      );
      const res = await startFormAttemptApi(recordId, {
        snapshotId,
        snapshotVersion,
        operationKey: opKey,
        ...(phoneDraft.trim().length > 0 ? { phone: phoneDraft.trim() } : {}),
        ...(workAuthDraft.trim().length > 0 ? { workAuthorization: workAuthDraft.trim() } : {}),
        ...(saturdayDraft.trim().length > 0
          ? {
              saturdayAvailability: saturdayDraft.trim(),
              saveSaturdayAvailability: !dontSaveSaturday,
            }
          : {}),
      });
      showToast(
        res.attempt.status === 'paused'
          ? 'Attempt paused — answer the highlighted step.'
          : 'Controlled form handoff started.',
      );
      await load();
    } catch (error) {
      await handleActionError(error);
    } finally {
      setBusyAction(null);
    }
  };

  const handleResume = async (attempt: FormAttemptView) => {
    if (busyAction !== null) {
      return;
    }
    if (
      attempt.pauseReason === 'missing_ordinary_answer' &&
      resumeAnswerDraft.trim().length === 0
    ) {
      setResumeValidationError('Type your answer.');
      return;
    }
    setResumeValidationError(null);
    setBusyAction('resume');
    setActionError(null);
    try {
      const opKey = getStableOpKey(
        `resume:${attempt.attemptId}:${String(attempt.recordRevision)}`,
        'ui_fresume',
      );
      const isSaturdayQuestion =
        attempt.missingQuestionPrompt === 'Are you available to work Saturdays?';
      const saveAnswer = isSaturdayQuestion ? !resumeDontSave : false;
      const resumed = await resumeFormAttemptApi(attempt.attemptId, {
        expectedRecordRevision: attempt.recordRevision,
        operationKey: opKey,
        ...(attempt.pauseReason === 'missing_ordinary_answer'
          ? {
              answerText: resumeAnswerDraft.trim(),
              saveAnswer,
            }
          : {}),
      });
      setResumeAnswerDraft('');
      showToast(
        attempt.pauseReason === 'missing_ordinary_answer'
          ? resumed.attempt.status === 'paused'
            ? saveAnswer
              ? 'Answer saved. One more form question needs your answer.'
              : 'Answer applied in memory. One more form question needs your answer.'
            : saveAnswer
              ? 'Answer saved and attempt resumed.'
              : 'Answer used once in memory. Not saved.'
          : 'Attempt resumed.',
      );
      await load();
    } catch (error) {
      await handleActionError(error);
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyReceipt = async (attempt: FormAttemptView) => {
    if (busyAction !== null || attempt.attemptRef === null) {
      return;
    }
    const trimmedReceipt = receiptIdDraft.trim();
    if (trimmedReceipt.length === 0) {
      setReceiptValidationError('Enter the receipt ID shown by the controlled practice form.');
      return;
    }
    setReceiptValidationError(null);
    setBusyAction('verify');
    setActionError(null);
    try {
      const opKey = getStableOpKey(
        `verify:${attempt.attemptId}:${trimmedReceipt}`,
        'ui_fverify',
      );
      await verifyFormReceiptApi(attempt.attemptId, {
        attemptRef: attempt.attemptRef,
        receiptId: trimmedReceipt,
        operationKey: opKey,
      });
      setReceiptIdDraft('');
      showToast('Receipt verified against the controlled receiver.');
      await load();
    } catch (error) {
      await handleActionError(error);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCompleteSimulation = async (attempt: FormAttemptView) => {
    if (busyAction !== null || attempt.review === null) {
      return;
    }
    setBusyAction('complete');
    setActionError(null);
    try {
      const opKey = getStableOpKey(
        `complete:${attempt.attemptId}:${String(attempt.recordRevision)}:${attempt.review.contentHash}`,
        'ui_fsim',
      );
      await completeSimulationApi(attempt.attemptId, {
        expectedRecordRevision: attempt.recordRevision,
        contentHash: attempt.review.contentHash,
        operationKey: opKey,
      });
      showToast('Simulation completed. Nothing was sent to a real employer.');
      await load();
    } catch (error) {
      await handleActionError(error);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePauseUnavailable = async (attempt: FormAttemptView) => {
    if (busyAction !== null) {
      return;
    }
    setBusyAction('pause');
    setActionError(null);
    try {
      const opKey = getStableOpKey(
        `pause:${attempt.attemptId}:${String(attempt.recordRevision)}`,
        'ui_fpause',
      );
      await pauseFormAttemptApi(attempt.attemptId, {
        reason: 'pdf_unavailable',
        message:
          'Paused because the original PDF or browser could not be completed right now. Attach the file in ChatGPT when ready.',
        operationKey: opKey,
      });
      showToast('Attempt paused in Needs You.');
      await load();
    } catch (error) {
      await handleActionError(error);
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestart = async (attempt: FormAttemptView) => {
    if (busyAction !== null) {
      return;
    }
    setBusyAction('restart');
    setActionError(null);
    try {
      const hasNewSnapshot = snapshotId !== undefined && snapshotVersion !== undefined;
      const opKey = getStableOpKey(
        `restart:${attempt.attemptId}:${String(attempt.recordRevision)}:${snapshotId ?? ''}:${String(snapshotVersion ?? '')}`,
        'ui_frestart',
      );
      await restartFormAttemptApi(attempt.attemptId, {
        expectedRecordRevision: attempt.recordRevision,
        operationKey: opKey,
        ...(hasNewSnapshot ? { snapshotId, snapshotVersion } : {}),
        ...(phoneDraft.trim().length > 0 ? { phone: phoneDraft.trim() } : {}),
        ...(workAuthDraft.trim().length > 0 ? { workAuthorization: workAuthDraft.trim() } : {}),
        ...(saturdayDraft.trim().length > 0
          ? {
              saturdayAvailability: saturdayDraft.trim(),
              saveSaturdayAvailability: !dontSaveSaturday,
            }
          : {}),
      });
      showToast('Previous reference invalidated. Started a fresh attempt.');
      await load();
    } catch (error) {
      await handleActionError(error);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancel = async (attempt: FormAttemptView) => {
    if (busyAction !== null) {
      return;
    }
    setBusyAction('cancel');
    setActionError(null);
    try {
      const opKey = getStableOpKey(
        `cancel:${attempt.attemptId}:${String(attempt.recordRevision)}`,
        'ui_fcancel',
      );
      await cancelFormAttemptApi(attempt.attemptId, {
        expectedRecordRevision: attempt.recordRevision,
        operationKey: opKey,
      });
      showToast('Attempt cancelled and temporary copies cleared.');
      await load();
    } catch (error) {
      await handleActionError(error);
    } finally {
      setBusyAction(null);
    }
  };

  const attempt = data?.attempt ?? null;
  const liveReview =
    attempt?.status === 'review_ready' &&
    attempt.review !== null &&
    attempt.review.receivedFields !== null &&
    attempt.review.fieldsMatched &&
    attempt.review.exactPdfBytesMatched &&
    attempt.review.postingStillCurrent &&
    attempt.canCompleteSimulation
      ? {
          ...attempt.review,
          receivedFields: attempt.review.receivedFields,
        }
      : null;

  return (
    <AppShell activeSection="applications">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        <Link
          to="/applications/$recordId"
          params={{ recordId }}
          className="tapjob-interactive -ml-1.5 -mt-2 inline-flex min-h-[44px] w-fit items-center gap-1 rounded-[12px] px-1.5 font-semibold text-link no-underline hover:bg-muted"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          <span>Application Details</span>
        </Link>

        <header className="grid min-w-0 gap-1">
          <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
            {attempt?.status === 'review_ready'
              ? 'Review Before Simulation'
              : attempt?.status === 'completed_simulated'
                ? 'Simulation Completed'
                : 'Form Handoff & Review'}
          </h1>
          {data !== null ? (
            <>
              <p className="break-words text-foreground">
                <strong className="font-semibold">{data.title}</strong> · {data.employer}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <RecordStatusChip status={data.recordStatus} />
                <StatusChip tone="neutral" label="Synthetic practice form" />
              </div>
            </>
          ) : (
            <p className="tapjob-supporting">
              Controlled synthetic practice form. Nothing is sent to a real employer.
            </p>
          )}
        </header>

        {loadError !== null ? (
          <Panel role="alert" className="grid gap-3" data-testid="form-review-load-error">
            <p className="tapjob-item-title text-destructive">Could not load form review</p>
            <p className="tapjob-supporting">{loadError}</p>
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

        {actionError !== null ? (
          <Inset role="alert" className="grid gap-1" data-testid="form-review-action-error">
            <p className="tapjob-label text-destructive">Action blocked</p>
            <p className="tapjob-supporting break-words text-foreground">{actionError}</p>
          </Inset>
        ) : null}

        {data === null && loading ? (
          <Panel aria-busy="true" className="grid gap-3">
            <div className="h-5 w-44 rounded bg-muted" />
            <div className="h-28 w-full rounded-[10px] bg-muted" />
          </Panel>
        ) : null}

        {/* State: Completed simulation */}
        {data !== null && attempt?.status === 'completed_simulated' ? (
          <Panel className="grid gap-4" data-testid="form-simulation-completed-panel">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
              <div className="grid gap-1 min-w-0">
                <h2 className="tapjob-section-title">
                  Simulated completion recorded
                </h2>
                <p className="tapjob-supporting">
                  Simulation only — nothing was sent to a real employer. Temporary form fields and
                  uploaded bytes were cleared from both Tapjob and the controlled receiver.
                </p>
              </div>
            </div>

            <Inset className="grid gap-2">
              <dl className="grid gap-2 text-[0.875rem]">
                <div className="grid gap-0.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-2">
                  <dt className="text-muted-foreground">Application ref</dt>
                  <dd className="tapjob-tabular break-all font-mono font-semibold">
                    {data.recordId}
                  </dd>
                </div>
                <div className="grid gap-0.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-2">
                  <dt className="text-muted-foreground">Revision</dt>
                  <dd className="tapjob-tabular font-semibold">Rev {data.recordRevision}</dd>
                </div>
                {attempt.receiptId !== null ? (
                  <div className="grid gap-0.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-2">
                    <dt className="text-muted-foreground">Verified receipt</dt>
                    <dd className="tapjob-tabular break-all font-mono">{attempt.receiptId}</dd>
                  </div>
                ) : null}
                {attempt.completedAt !== null ? (
                  <div className="grid gap-0.5 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-2">
                    <dt className="text-muted-foreground">Completed</dt>
                    <dd className="tapjob-tabular">{formatTimestamp(attempt.completedAt)}</dd>
                  </div>
                ) : null}
              </dl>
            </Inset>

            <div className="flex flex-wrap gap-2">
              <Button asChild variant="primary" className="sm:w-auto">
                <Link to="/applications/$recordId" params={{ recordId: data.recordId }}>
                  See application timeline
                </Link>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  copyText(data.recordId, 'Application reference copied.');
                }}
              >
                <Copy className="h-4 w-4" aria-hidden="true" />
                <span>Copy ref</span>
              </Button>
            </div>
          </Panel>
        ) : null}

        {/* State: Exact Web Review before Explicit Simulation (strictly requires available matching live evidence) */}
        {data !== null && attempt !== null && liveReview !== null ? (
          <>
            <Panel className="grid gap-4" data-testid="form-exact-review-panel">
              <div className="flex items-center gap-2 font-semibold text-foreground">
                <TapTargetIcon className="h-5 w-5 text-primary" />
                <span>Waiting for your approval to complete simulation</span>
              </div>

              <Inset className="grid gap-1">
                <p className="tapjob-label text-foreground">
                  Simulation only — no real employer is contacted
                </p>
                <p className="tapjob-supporting">
                  Tapjob verified the controlled receiving form’s exact fields and PDF bytes directly.
                  Only pressing “Complete simulation” here in Tapjob marks it simulated.
                </p>
              </Inset>

              <div className="grid gap-2">
                <h2 className="tapjob-section-title">Exact Fields Received</h2>
                <dl
                  className="grid gap-2.5 text-[0.9375rem]"
                  data-testid="form-review-fields-list"
                >
                  {FORM_ORDINARY_FIELD_NAMES.map((fieldName) => {
                    const val = liveReview.receivedFields[fieldName];
                    const isOneOff = liveReview.oneOffFieldNames.includes(fieldName);
                    return (
                      <div
                        key={fieldName}
                        className="grid gap-0.5 border-b border-border pb-2 last:border-b-0 last:pb-0 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-2"
                      >
                        <dt className="text-[0.875rem] text-muted-foreground">
                          {FIELD_LABELS[fieldName]}
                        </dt>
                        <dd className="grid gap-1 min-w-0">
                          <span className="break-words font-semibold text-foreground">{val}</span>
                          {isOneOff ? (
                            <span className="tapjob-supporting text-[0.75rem]">
                              Used once in memory — will not be saved in Saved Answers or history
                            </span>
                          ) : null}
                        </dd>
                      </div>
                    );
                  })}
                </dl>
              </div>

              {liveReview.fileSummary !== null ? (
                <Inset className="grid gap-2" data-testid="form-review-pdf-evidence">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[0.875rem] font-semibold text-foreground">
                      <FileText className="h-4 w-4 text-success" aria-hidden="true" />
                      <span className="break-all">{liveReview.fileSummary.filename}</span>
                    </span>
                    <StatusChip tone="ok" label="Exact PDF bytes verified" />
                  </div>
                  <dl className="grid gap-1 text-[0.75rem] text-muted-foreground">
                    <div className="flex flex-wrap justify-between gap-2">
                      <dt>Byte size</dt>
                      <dd className="tapjob-tabular font-semibold text-foreground">
                        {formatBytes(liveReview.fileSummary.receivedByteLength)} (
                        {String(liveReview.fileSummary.receivedByteLength)} bytes)
                      </dd>
                    </div>
                    <div className="flex flex-wrap justify-between gap-2">
                      <dt>SHA-256</dt>
                      <dd className="tapjob-tabular break-all font-mono text-foreground">
                        {liveReview.fileSummary.receivedSha256.slice(0, 24)}…
                      </dd>
                    </div>
                  </dl>
                </Inset>
              ) : null}

              <div className="flex flex-wrap items-center gap-2 text-[0.75rem] text-muted-foreground">
                <span className="inline-flex items-center gap-1 font-semibold text-success">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>
                    Posting open ({attempt.postingVersion} · Rev {attempt.postingRevision})
                  </span>
                </span>
                <span className="tapjob-tabular">· Receipt {attempt.receiptId}</span>
                <span className="tapjob-tabular">
                  · Hash {liveReview.contentHash.slice(0, 12)}
                </span>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  pending={busyAction === 'restart'}
                  disabled={busyAction !== null}
                  onClick={() => {
                    void handleRestart(attempt);
                  }}
                >
                  Restart fresh attempt
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  pending={busyAction === 'cancel'}
                  disabled={busyAction !== null}
                  onClick={() => {
                    void handleCancel(attempt);
                  }}
                >
                  Cancel and return to Openings
                </Button>
              </div>
            </Panel>

            <div className="tapjob-actionbar">
              <Button
                type="button"
                variant="primary"
                className="lg:w-auto lg:min-w-[14rem] lg:justify-self-start"
                pending={busyAction === 'complete'}
                disabled={busyAction !== null || !attempt.canCompleteSimulation}
                data-testid="complete-simulation-button"
                onClick={() => {
                  void handleCompleteSimulation(attempt);
                }}
              >
                Complete simulation
              </Button>
            </div>
          </>
        ) : null}

        {/* State: Review evidence unavailable or invalidated — completion blocked */}
        {data !== null && attempt?.status === 'review_ready' && liveReview === null ? (
          <Panel className="grid gap-4" data-testid="form-review-evidence-unavailable">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
              <div className="grid gap-1 min-w-0">
                <h2 className="tapjob-section-title">Exact review evidence unavailable</h2>
                <p className="tapjob-supporting">
                  Tapjob could not verify live matching fields and PDF bytes from the controlled
                  receiver. Simulation cannot be completed until exact review evidence is confirmed.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                pending={loading}
                onClick={() => {
                  void load();
                }}
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Reload review evidence</span>
              </Button>
              {attempt.canRestart ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  pending={busyAction === 'restart'}
                  disabled={busyAction !== null}
                  onClick={() => {
                    void handleRestart(attempt);
                  }}
                >
                  Restart fresh attempt
                </Button>
              ) : null}
              {attempt.canCancel ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  pending={busyAction === 'cancel'}
                  disabled={busyAction !== null}
                  onClick={() => {
                    void handleCancel(attempt);
                  }}
                >
                  Cancel and return to Openings
                </Button>
              ) : (
                <Button asChild variant="outline" size="sm">
                  <Link to="/openings" search={{ filter: 'all' }}>
                    Back to Openings
                  </Link>
                </Button>
              )}
            </div>
          </Panel>
        ) : null}

        {/* State: Awaiting submission on controlled form */}
        {data !== null && attempt?.status === 'awaiting_submission' ? (
          <>
            <Panel className="grid gap-4" data-testid="form-awaiting-submission-panel">
              <div className="grid gap-1">
                <h2 className="tapjob-section-title">Continue in ChatGPT or Practice Form</h2>
                <p className="tapjob-supporting">
                  The controlled opening and your profile were checked just now. Fill the controlled
                  form using the single-use reference below, then verify the receipt here before
                  completing simulation.
                </p>
              </div>

              <Inset className="grid gap-2.5">
                <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
                  <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Say this in ChatGPT</span>
                </span>
                <blockquote className="font-semibold [overflow-wrap:anywhere]">
                  “{attempt.copyablePrompt}”
                </blockquote>
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      copyText(attempt.copyablePrompt);
                    }}
                  >
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>Copy prompt</span>
                  </Button>
                </div>
              </Inset>

              <Inset className="grid gap-2">
                <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
                  <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Your résumé PDF</span>
                </span>
                {attempt.pdfPlan.hasSavedResume && attempt.pdfPlan.filename !== null ? (
                  <>
                    <p className="break-all font-semibold text-foreground">
                      {attempt.pdfPlan.filename}
                      {attempt.pdfPlan.byteSize !== null
                        ? ` (${formatBytes(attempt.pdfPlan.byteSize)})`
                        : ''}
                    </p>
                    <p className="tapjob-supporting">
                      Pinned to this active attempt only. Unmodified original PDF bytes.
                    </p>
                    <div>
                      <a
                        href={getAttemptOriginalPdfUrl(attempt.attemptId)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 font-semibold text-link underline"
                        data-testid="download-pinned-pdf-link"
                      >
                        <FileText className="h-4 w-4" aria-hidden="true" />
                        <span>Download pinned original PDF</span>
                      </a>
                    </div>
                  </>
                ) : (
                  <p className="tapjob-supporting">
                    {attempt.pdfPlan.manualAttachmentInstructions ??
                      'No PDF is saved in your profile. Attach your original synthetic PDF fixture directly in ChatGPT.'}
                  </p>
                )}
              </Inset>

              {attempt.formUrl !== null ? (
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={attempt.formUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[44px] items-center gap-1.5 font-semibold text-link underline break-all"
                    data-testid="open-controlled-form-link"
                  >
                    <span>Open controlled practice form</span>
                    <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
                  </a>
                </div>
              ) : null}

              <form
                className="grid gap-3 border-t border-border pt-3"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleVerifyReceipt(attempt);
                }}
              >
                <div className="grid gap-1.5">
                  <label htmlFor="form-receipt-id" className="tapjob-label">
                    Controlled form receipt ID
                  </label>
                  <input
                    id="form-receipt-id"
                    type="text"
                    value={receiptIdDraft}
                    disabled={busyAction !== null}
                    onChange={(event) => {
                      setReceiptIdDraft(event.target.value);
                      setReceiptValidationError(null);
                    }}
                    placeholder="rcpt_..."
                    aria-invalid={receiptValidationError !== null ? true : undefined}
                    className="min-h-[48px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2.5 text-[1rem] text-foreground disabled:opacity-60"
                  />
                  {receiptValidationError !== null ? (
                    <p role="alert" className="flex items-center gap-1.5 text-[0.875rem] text-destructive">
                      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{receiptValidationError}</span>
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    variant="primary"
                    pending={busyAction === 'verify'}
                    disabled={busyAction !== null}
                    className="sm:w-auto"
                    data-testid="verify-receipt-button"
                  >
                    Verify receipt for review
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    pending={busyAction === 'pause'}
                    disabled={busyAction !== null}
                    onClick={() => {
                      void handlePauseUnavailable(attempt);
                    }}
                  >
                    Pause (file unavailable)
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    pending={busyAction === 'cancel'}
                    disabled={busyAction !== null}
                    onClick={() => {
                      void handleCancel(attempt);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </Panel>
          </>
        ) : null}

        {/* State: Paused / Expired / Invalidated / Cancelled */}
        {data !== null &&
        attempt !== null &&
        (attempt.status === 'paused' ||
          attempt.status === 'expired' ||
          attempt.status === 'invalidated' ||
          attempt.status === 'cancelled') ? (
          <Panel className="grid gap-4" data-testid="form-paused-or-terminal-panel">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
              <div className="grid gap-1 min-w-0">
                <h2 className="tapjob-section-title">
                  {attempt.status === 'cancelled'
                    ? 'Attempt cancelled'
                    : pauseHeadline(attempt.pauseReason)}
                </h2>
                <p className="tapjob-supporting break-words">
                  {attempt.pauseMessage ??
                    'Temporary data was cleared. Start a fresh attempt after rechecking the opening.'}
                </p>
              </div>
            </div>

            {attempt.status === 'paused' &&
            attempt.pauseReason === 'missing_ordinary_answer' &&
            attempt.missingQuestionPrompt !== null &&
            attempt.canResume ? (
              <form
                className="grid gap-3"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleResume(attempt);
                }}
              >
                <div className="grid gap-1.5">
                  <label htmlFor="resume-answer-input" className="tapjob-label">
                    {attempt.missingQuestionPrompt}
                  </label>
                  <input
                    id="resume-answer-input"
                    type="text"
                    value={resumeAnswerDraft}
                    disabled={busyAction !== null}
                    onChange={(event) => {
                      setResumeAnswerDraft(event.target.value);
                      setResumeValidationError(null);
                    }}
                    aria-invalid={resumeValidationError !== null ? true : undefined}
                    className="min-h-[48px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2.5 text-[1rem] text-foreground disabled:opacity-60"
                  />
                  {resumeValidationError !== null ? (
                    <p role="alert" className="flex items-center gap-1.5 text-[0.875rem] text-destructive">
                      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{resumeValidationError}</span>
                    </p>
                  ) : null}
                </div>

                {attempt.missingQuestionPrompt === 'Are you available to work Saturdays?' ? (
                  <label className="flex items-start gap-3 min-h-[48px] rounded-[12px] border-[1.5px] border-border-strong bg-card p-3.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={resumeDontSave}
                      disabled={busyAction !== null}
                      onChange={(event) => {
                        setResumeDontSave(event.target.checked);
                      }}
                      className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--link)]"
                    />
                    <span className="grid gap-0.5">
                      <span className="font-semibold">Don’t save this answer</span>
                      <span className="tapjob-supporting">
                        Use it only for this attempt in memory without storing it in Saved Answers or
                        history.
                      </span>
                    </span>
                  </label>
                ) : (
                  <p className="tapjob-supporting">
                    Used only for this practice form attempt in memory — not saved in Saved Answers.
                  </p>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    variant="primary"
                    pending={busyAction === 'resume'}
                    disabled={busyAction !== null}
                    className="sm:w-auto"
                    data-testid="resume-paused-answer-button"
                  >
                    Continue form handoff
                  </Button>
                  {attempt.canCancel ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      pending={busyAction === 'cancel'}
                      disabled={busyAction !== null}
                      onClick={() => {
                        void handleCancel(attempt);
                      }}
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </form>
            ) : attempt.status === 'paused' &&
              attempt.pauseReason === 'unresolved_unknown_outcome' ? (
              <div className="grid gap-3" data-testid="form-unresolved-outcome-panel">
                <Inset className="grid gap-1">
                  <p className="tapjob-label text-foreground">
                    Outcome could not be verified — duplicate completion blocked
                  </p>
                  <p className="tapjob-supporting">
                    Tapjob recorded your approval intent before the controlled receiver lost its
                    in-memory attempt state. Because neither completion nor non-completion can be
                    confirmed, Tapjob does not claim success or failure and keeps this attempt
                    closed to further completion.
                  </p>
                </Inset>
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="primary" size="sm">
                    <Link to="/openings" search={{ filter: 'all' }}>
                      Back to Openings
                    </Link>
                  </Button>
                  <Button asChild variant="outline" size="sm">
                    <Link to="/needs-you">Back to Needs You</Link>
                  </Button>
                  <Button asChild variant="text" size="sm">
                    <Link to="/applications/$recordId" params={{ recordId: data.recordId }}>
                      See application details
                    </Link>
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <Inset className="grid gap-2.5">
                  <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Say this in ChatGPT</span>
                  </span>
                  <blockquote className="font-semibold [overflow-wrap:anywhere]">
                    “{attempt.copyablePrompt}”
                  </blockquote>
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        copyText(attempt.copyablePrompt);
                      }}
                    >
                      <Copy className="h-4 w-4" aria-hidden="true" />
                      <span>Copy</span>
                    </Button>
                  </div>
                </Inset>

                {attempt.status === 'paused' && attempt.pauseReason === 'unknown_outcome' ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      pending={loading}
                      data-testid="inspect-unknown-outcome-button"
                      onClick={() => {
                        void load();
                      }}
                    >
                      <RefreshCw className="h-4 w-4" aria-hidden="true" />
                      <span>Inspect latest status</span>
                    </Button>
                    <Button asChild variant="outline" size="sm">
                      <Link to="/openings" search={{ filter: 'all' }}>
                        Back to Openings
                      </Link>
                    </Button>
                    <Button asChild variant="text" size="sm">
                      <Link to="/applications/$recordId" params={{ recordId: data.recordId }}>
                        See details
                      </Link>
                    </Button>
                  </div>
                ) : (
                  <>
                    {attempt.canRestart ? (
                      <div className="grid gap-3 border-t border-border pt-3">
                        <div className="grid gap-1">
                          <h3 className="tapjob-label">
                            {snapshotId !== undefined && snapshotVersion !== undefined
                              ? `Restart using reviewed snapshot ${snapshotId} (v${String(snapshotVersion)})`
                              : 'Restart with fresh inputs (optional)'}
                          </h3>
                          <p className="tapjob-supporting">
                            Leave fields blank to pause for them later or reuse Saved Answers. Only
                            values you enter here are sent.
                          </p>
                        </div>
                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <div className="grid gap-1">
                            <label htmlFor="restart-phone" className="tapjob-label">
                              Phone number
                            </label>
                            <input
                              id="restart-phone"
                              type="text"
                              value={phoneDraft}
                              placeholder="e.g. (509) 555-0142"
                              disabled={busyAction !== null}
                              onChange={(event) => {
                                setPhoneDraft(event.target.value);
                              }}
                              className="min-h-[44px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2 text-[1rem] text-foreground"
                            />
                          </div>
                          <div className="grid gap-1">
                            <label htmlFor="restart-work-auth" className="tapjob-label">
                              Work authorization
                            </label>
                            <input
                              id="restart-work-auth"
                              type="text"
                              value={workAuthDraft}
                              placeholder="e.g. Yes"
                              disabled={busyAction !== null}
                              onChange={(event) => {
                                setWorkAuthDraft(event.target.value);
                              }}
                              className="min-h-[44px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2 text-[1rem] text-foreground"
                            />
                          </div>
                        </div>
                        <div className="grid gap-1">
                          <label htmlFor="restart-saturday" className="tapjob-label">
                            Saturday availability{' '}
                            <span className="font-normal text-muted-foreground">
                              (optional if already saved)
                            </span>
                          </label>
                          <input
                            id="restart-saturday"
                            type="text"
                            value={saturdayDraft}
                            placeholder="Leave blank to reuse Saved Answers"
                            disabled={busyAction !== null}
                            onChange={(event) => {
                              setSaturdayDraft(event.target.value);
                            }}
                            className="min-h-[44px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2 text-[1rem] text-foreground"
                          />
                        </div>
                        {saturdayDraft.trim().length > 0 ? (
                          <label className="flex items-start gap-3 min-h-[48px] rounded-[12px] border-[1.5px] border-border-strong bg-card p-3.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={dontSaveSaturday}
                              disabled={busyAction !== null}
                              onChange={(event) => {
                                setDontSaveSaturday(event.target.checked);
                              }}
                              className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--link)]"
                            />
                            <span className="grid gap-0.5">
                              <span className="font-semibold">Don’t save this answer</span>
                              <span className="tapjob-supporting">
                                Keep it in memory for this practice form only.
                              </span>
                            </span>
                          </label>
                        ) : null}
                      </div>
                    ) : null}

                    <div className="flex flex-wrap gap-2">
                      {attempt.status === 'paused' && attempt.canResume ? (
                        <Button
                          type="button"
                          variant="primary"
                          pending={busyAction === 'resume'}
                          disabled={busyAction !== null}
                          className="sm:w-auto"
                          data-testid="resume-recoverable-button"
                          onClick={() => {
                            void handleResume(attempt);
                          }}
                        >
                          Resume form handoff
                        </Button>
                      ) : null}
                      {attempt.canRestart ? (
                        <Button
                          type="button"
                          variant={attempt.canResume ? 'outline' : 'primary'}
                          pending={busyAction === 'restart'}
                          disabled={busyAction !== null}
                          className="sm:w-auto"
                          data-testid="restart-attempt-button"
                          onClick={() => {
                            void handleRestart(attempt);
                          }}
                        >
                          Restart fresh attempt
                        </Button>
                      ) : null}
                      {(attempt.pauseReason === 'posting_changed' ||
                        attempt.pauseReason === 'posting_closed') &&
                      snapshotId === undefined ? (
                        <Button asChild variant="outline" size="sm">
                          <Link to="/openings" search={{ filter: 'all' }}>
                            Recheck opening in Openings
                          </Link>
                        </Button>
                      ) : null}
                      {attempt.canCancel ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          pending={busyAction === 'cancel'}
                          disabled={busyAction !== null}
                          onClick={() => {
                            void handleCancel(attempt);
                          }}
                        >
                          Cancel and return to Openings
                        </Button>
                      ) : (
                        <Button asChild variant="outline" size="sm">
                          <Link to="/openings" search={{ filter: 'all' }}>
                            Back to Openings
                          </Link>
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
          </Panel>
        ) : null}

        {/* State: No attempt yet — start from reviewed snapshot */}
        {data !== null && attempt === null ? (
          <Panel className="grid gap-4" data-testid="form-start-handoff-panel">
            <div className="grid gap-1">
              <h2 className="tapjob-section-title">Start Controlled Practice Form</h2>
              <p className="tapjob-supporting">
                Tapjob rechecks this opening against the controlled receiver and your profile before
                releasing any fields or pinning your original PDF.
              </p>
            </div>

            {snapshotId !== undefined && snapshotVersion !== undefined ? (
              <form
                className="grid gap-3"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleStartFromSnapshot();
                }}
              >
                <div className="grid gap-1.5">
                  <label htmlFor="start-phone" className="tapjob-label">
                    Phone number
                  </label>
                  <input
                    id="start-phone"
                    type="text"
                    value={phoneDraft}
                    placeholder="e.g. (509) 555-0142"
                    disabled={busyAction !== null}
                    onChange={(event) => {
                      setPhoneDraft(event.target.value);
                    }}
                    className="min-h-[48px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2.5 text-[1rem] text-foreground"
                  />
                </div>

                <div className="grid gap-1.5">
                  <label htmlFor="start-work-auth" className="tapjob-label">
                    Work authorization
                  </label>
                  <input
                    id="start-work-auth"
                    type="text"
                    value={workAuthDraft}
                    placeholder="e.g. Yes"
                    disabled={busyAction !== null}
                    onChange={(event) => {
                      setWorkAuthDraft(event.target.value);
                    }}
                    className="min-h-[48px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2.5 text-[1rem] text-foreground"
                  />
                </div>

                <div className="grid gap-1.5">
                  <label htmlFor="start-saturday" className="tapjob-label">
                    Saturday availability{' '}
                    <span className="font-normal text-muted-foreground">
                      (optional if already saved)
                    </span>
                  </label>
                  <input
                    id="start-saturday"
                    type="text"
                    value={saturdayDraft}
                    disabled={busyAction !== null}
                    onChange={(event) => {
                      setSaturdayDraft(event.target.value);
                    }}
                    placeholder="Leave blank to reuse Saved Answers"
                    className="min-h-[48px] w-full rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-2.5 text-[1rem] text-foreground"
                  />
                </div>

                {saturdayDraft.trim().length > 0 ? (
                  <label className="flex items-start gap-3 min-h-[48px] rounded-[12px] border-[1.5px] border-border-strong bg-card p-3.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dontSaveSaturday}
                      disabled={busyAction !== null}
                      onChange={(event) => {
                        setDontSaveSaturday(event.target.checked);
                      }}
                      className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--link)]"
                    />
                    <span className="grid gap-0.5">
                      <span className="font-semibold">Don’t save this answer</span>
                      <span className="tapjob-supporting">
                        Keep it in memory for this practice form only.
                      </span>
                    </span>
                  </label>
                ) : null}

                <div>
                  <Button
                    type="submit"
                    variant="primary"
                    pending={busyAction === 'start'}
                    disabled={busyAction !== null}
                    className="sm:w-auto"
                    data-testid="start-form-handoff-button"
                  >
                    Start controlled form handoff
                  </Button>
                </div>
              </form>
            ) : (
              <div className="grid gap-2">
                <p className="tapjob-supporting">
                  Lock a reviewed ready-set snapshot from Openings first, then start the controlled
                  form handoff from that snapshot or via ChatGPT.
                </p>
                <div>
                  <Button asChild variant="outline" size="sm">
                    <Link to="/openings" search={{ filter: 'all' }}>
                      Go to Openings
                    </Link>
                  </Button>
                </div>
              </div>
            )}
          </Panel>
        ) : null}
      </div>
    </AppShell>
  );
}
