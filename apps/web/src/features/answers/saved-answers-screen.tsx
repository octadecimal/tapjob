import {
  MAX_ANSWER_VALUE_LENGTH,
  type AnswerMeaningKey,
  type OperationKey,
  type SavedAnswer,
} from '@tapjob/shared';
import { Link } from '@tanstack/react-router';
import { AlertCircle, ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell } from '../../components/shell/app-shell';
import { Button } from '../../components/ui/button';
import { cn } from '../../components/ui/cn';
import { Inset, Panel } from '../../components/ui/panel';
import { showToast } from '../../state/ui-store';
import {
  AnswersApiError,
  createAnswerOperationKey,
  deleteSavedAnswer,
  editSavedAnswer,
  fetchAnswerOperationStatus,
  fetchSavedAnswers,
  type AnswersApiOptions,
} from './api';

export interface SavedAnswersScreenProps {
  readonly selectedMeaningKey?: AnswerMeaningKey | undefined;
  readonly backLabel?: string;
  readonly onBack?: () => void;
  readonly onSelectMeaning?: (meaningKey: AnswerMeaningKey | undefined) => void;
  readonly apiOptions?: AnswersApiOptions;
}

type LoadState =
  | { readonly phase: 'loading'; readonly answers: readonly SavedAnswer[] }
  | { readonly phase: 'ready'; readonly answers: readonly SavedAnswer[] }
  | {
      readonly phase: 'error';
      readonly answers: readonly SavedAnswer[];
      readonly unauthorized: boolean;
      readonly message: string;
    };

function formatUsageCount(count: number): string {
  return count === 1 ? '1 application' : `${String(count)} applications`;
}

function formatConfirmedDate(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return isoTimestamp;
  }
  const now = new Date();
  const sameDay =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate();
  if (sameDay) {
    return 'today';
  }
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

interface AnswerDetailPaneProps {
  readonly answer: SavedAnswer;
  readonly headingLevel: 'h1' | 'h2';
  readonly reloadError: string | null;
  readonly onBackToList: () => void;
  readonly onAnswerUpdated: (answer: SavedAnswer, invalidatedCount: number) => void;
  readonly onAnswerDeleted: (meaningKey: AnswerMeaningKey, invalidatedCount: number) => void;
  readonly onReloadList: () => Promise<void>;
  readonly apiOptions?: AnswersApiOptions | undefined;
}

function AnswerDetailPane({
  answer,
  headingLevel,
  reloadError,
  onBackToList,
  onAnswerUpdated,
  onAnswerDeleted,
  onReloadList,
  apiOptions,
}: AnswerDetailPaneProps) {
  const [draft, setDraft] = useState(answer.value);
  const [serverSnapshot, setServerSnapshot] = useState({
    revision: answer.revision,
    value: answer.value,
  });
  const [staleRefreshNotice, setStaleRefreshNotice] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<{
    readonly message: string;
    readonly isStale: boolean;
  } | null>(null);
  const [deleteError, setDeleteError] = useState<{
    readonly message: string;
    readonly isStale: boolean;
  } | null>(null);
  const [uncertainSaveOpKey, setUncertainSaveOpKey] = useState<OperationKey | null>(null);
  const [isCheckingStatus, setIsCheckingStatus] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const editOpKeyRef = useRef<{ readonly key: OperationKey; readonly revision: number } | null>(
    null,
  );
  const deleteOpKeyRef = useRef<{ readonly key: OperationKey; readonly revision: number } | null>(
    null,
  );

  // Retain unsaved draft when a stale reload refreshes server revision/value.
  if (answer.revision !== serverSnapshot.revision || answer.value !== serverSnapshot.value) {
    const hadUnsavedDraft = draft !== serverSnapshot.value;
    setServerSnapshot({ revision: answer.revision, value: answer.value });
    setSaveError(null);
    setDeleteError(null);
    setUncertainSaveOpKey(null);
    if (!hadUnsavedDraft) {
      setDraft(answer.value);
      setStaleRefreshNotice(null);
    } else if (draft !== answer.value) {
      setStaleRefreshNotice(
        `Loaded the latest saved answer (“${answer.value}”). Your unsaved draft is still in the box below.`,
      );
    } else {
      setStaleRefreshNotice(null);
    }
  }

  const isLocked = isSaving || isDeleting || isCheckingStatus || uncertainSaveOpKey !== null;

  const handleDraftChange = (nextValue: string) => {
    if (isLocked) {
      return;
    }
    setDraft(nextValue);
    editOpKeyRef.current = null;
    if (validationError !== null && nextValue.trim().length > 0 && nextValue.trim().length <= MAX_ANSWER_VALUE_LENGTH) {
      setValidationError(null);
    }
    if (saveError !== null) {
      setSaveError(null);
    }
  };

  const handleSave = async () => {
    if (isLocked) {
      return;
    }
    const trimmed = draft.trim();
    if (trimmed.length === 0) {
      setValidationError('Enter your answer.');
      return;
    }
    if (trimmed.length > MAX_ANSWER_VALUE_LENGTH) {
      setValidationError(`Keep your answer to ${String(MAX_ANSWER_VALUE_LENGTH)} characters or fewer.`);
      return;
    }

    setValidationError(null);
    setSaveError(null);
    setDeleteError(null);
    setIsSaving(true);

    if (editOpKeyRef.current?.revision !== answer.revision) {
      editOpKeyRef.current = {
        key: createAnswerOperationKey('edit'),
        revision: answer.revision,
      };
    }
    const opKey = editOpKeyRef.current.key;

    try {
      const result = await editSavedAnswer(
        answer.meaningKey,
        {
          value: trimmed,
          expectedRevision: answer.revision,
          operationKey: opKey,
        },
        apiOptions,
      );
      editOpKeyRef.current = null;
      setUncertainSaveOpKey(null);
      setStaleRefreshNotice(null);
      setServerSnapshot({ revision: result.answer.revision, value: result.answer.value });
      setDraft(result.answer.value);
      onAnswerUpdated(result.answer, result.invalidatedRecordIds.length);
      showToast(
        result.invalidatedRecordIds.length > 0
          ? 'Answer saved. Pending reviews will ask again.'
          : 'Answer saved.',
      );
    } catch (error) {
      const apiErr = error instanceof AnswersApiError ? error : null;
      if (apiErr?.isUncertainWrite()) {
        setUncertainSaveOpKey(opKey);
        setSaveError({
          message: apiErr.message,
          isStale: false,
        });
      } else {
        const isStale =
          apiErr !== null &&
          (apiErr.code === 'STALE_REVISION' ||
            apiErr.code === 'STALE_REPLAY' ||
            apiErr.code === 'NOT_FOUND');
        if (isStale) {
          editOpKeyRef.current = null;
        }
        setSaveError({
          message: apiErr?.message ?? 'Could not save your answer. Your draft is still here.',
          isStale,
        });
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleCheckUncertainSave = async () => {
    if (uncertainSaveOpKey === null || isCheckingStatus) {
      return;
    }
    setIsCheckingStatus(true);
    try {
      const status = await fetchAnswerOperationStatus(uncertainSaveOpKey, apiOptions);
      if (status.status === 'not_found') {
        setUncertainSaveOpKey(null);
        setSaveError({
          message: 'Your edit was not saved yet. Your draft is still here—try saving again.',
          isStale: false,
        });
      } else if (status.status === 'committed' && status.answer !== null) {
        editOpKeyRef.current = null;
        setUncertainSaveOpKey(null);
        setSaveError(null);
        setStaleRefreshNotice(null);
        setServerSnapshot({ revision: status.answer.revision, value: status.answer.value });
        setDraft(status.answer.value);
        onAnswerUpdated(status.answer, status.invalidatedRecordIds.length);
        showToast('Your edit was already saved.');
      } else {
        editOpKeyRef.current = null;
        setUncertainSaveOpKey(null);
        setSaveError({
          message: 'This answer changed after your request. Reload to see the latest version.',
          isStale: true,
        });
      }
    } catch (error) {
      const apiErr = error instanceof AnswersApiError ? error : null;
      setSaveError({
        message: apiErr?.message ?? 'Could not check save status. Try checking again.',
        isStale: false,
      });
    } finally {
      setIsCheckingStatus(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (isDeleting || isSaving || isCheckingStatus) {
      return;
    }
    setDeleteError(null);
    setSaveError(null);
    setIsDeleting(true);

    if (deleteOpKeyRef.current?.revision !== answer.revision) {
      deleteOpKeyRef.current = {
        key: createAnswerOperationKey('delete'),
        revision: answer.revision,
      };
    }
    const opKey = deleteOpKeyRef.current.key;

    try {
      const result = await deleteSavedAnswer(
        answer.meaningKey,
        {
          expectedRevision: answer.revision,
          confirmed: true,
          operationKey: opKey,
        },
        apiOptions,
      );
      deleteOpKeyRef.current = null;
      setConfirmDelete(false);
      onAnswerDeleted(answer.meaningKey, result.invalidatedRecordIds.length);
      showToast(
        result.invalidatedRecordIds.length > 0
          ? 'Answer deleted. Pending reviews will ask again.'
          : 'Answer deleted.',
        3000,
        { preserveNextNavigation: true },
      );
    } catch (error) {
      const apiErr = error instanceof AnswersApiError ? error : null;
      const isStale =
        apiErr !== null &&
        (apiErr.code === 'STALE_REVISION' ||
          apiErr.code === 'STALE_REPLAY' ||
          apiErr.code === 'NOT_FOUND');
      if (isStale) {
        deleteOpKeyRef.current = null;
      }
      setDeleteError({
        message: apiErr?.message ?? 'Could not delete this answer. Try again.',
        isStale,
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const HeadingTag = headingLevel;

  return (
    <div className="grid gap-4 content-start min-w-0">
      <button
        type="button"
        onClick={onBackToList}
        className="tapjob-interactive inline-flex items-center gap-1 min-h-[44px] -mt-2.5 -mb-1.5 -ml-1.5 pr-2 w-fit font-semibold text-link bg-transparent border-0 cursor-pointer min-[1200px]:hidden"
      >
        <ChevronLeft className="h-5 w-5 shrink-0" aria-hidden="true" />
        <span>Saved Answers</span>
      </button>

      <header className="grid gap-1">
        <HeadingTag tabIndex={-1} className="tapjob-page-title focus:outline-none">
          Edit Answer
        </HeadingTag>
      </header>

      {reloadError !== null ? (
        <Panel role="alert" className="grid gap-2">
          <p className="flex items-center gap-1.5 text-[0.875rem] font-semibold text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{reloadError}</span>
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void onReloadList();
            }}
          >
            Try again
          </Button>
        </Panel>
      ) : null}

      <Panel className="grid gap-4">
        <div className="grid gap-1.5">
          <span className="tapjob-supporting">Question</span>
          <p className="font-semibold text-foreground break-words">{answer.canonicalQuestion}</p>
        </div>

        {staleRefreshNotice !== null ? (
          <Inset role="note" className="grid gap-2">
            <p className="text-[0.875rem] text-foreground">{staleRefreshNotice}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isLocked}
              onClick={() => {
                setDraft(answer.value);
                setStaleRefreshNotice(null);
                setValidationError(null);
              }}
            >
              Use server answer
            </Button>
          </Inset>
        ) : null}

        <div className="grid gap-1.5">
          <label htmlFor="saved-answer-value" className="tapjob-label text-foreground">
            Your answer
          </label>
          <input
            id="saved-answer-value"
            type="text"
            maxLength={MAX_ANSWER_VALUE_LENGTH}
            disabled={isLocked}
            value={draft}
            onChange={(event) => {
              handleDraftChange(event.target.value);
            }}
            aria-invalid={validationError !== null ? 'true' : undefined}
            aria-describedby={validationError !== null ? 'saved-answer-value-error' : undefined}
            className="w-full min-h-[48px] rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-3 text-[1rem] leading-[1.4] text-foreground disabled:opacity-60 disabled:bg-muted"
          />
          {validationError !== null ? (
            <p
              id="saved-answer-value-error"
              role="alert"
              className="flex items-center gap-1.5 text-[0.875rem] text-destructive"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{validationError}</span>
            </p>
          ) : null}
        </div>

        {saveError !== null ? (
          <Inset role="alert" className="grid gap-2">
            <p className="flex items-center gap-1.5 text-[0.875rem] font-semibold text-destructive">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{saveError.message}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {uncertainSaveOpKey !== null ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  pending={isCheckingStatus}
                  onClick={() => {
                    void handleCheckUncertainSave();
                  }}
                >
                  Check whether it saved
                </Button>
              ) : saveError.isStale ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void onReloadList();
                  }}
                >
                  Reload latest answer
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void handleSave();
                  }}
                >
                  Try again
                </Button>
              )}
            </div>
          </Inset>
        ) : null}

        <p className="tapjob-supporting tapjob-tabular">
          Used on {formatUsageCount(answer.usedCount)}. You last confirmed it{' '}
          {formatConfirmedDate(answer.lastConfirmedAt)}. Changing it does not change applications
          already sent.
        </p>
      </Panel>

      <div
        className={cn(
          'grid gap-2 min-[960px]:static min-[960px]:mx-0 min-[960px]:border-0 min-[960px]:bg-transparent min-[960px]:p-0',
          confirmDelete
            ? 'static'
            : 'sticky bottom-0 z-10 -mx-4 border-t border-border bg-background px-4 py-3',
        )}
      >
        <Button
          type="button"
          variant="primary"
          pending={isSaving}
          disabled={isDeleting || isCheckingStatus || uncertainSaveOpKey !== null}
          className="min-[960px]:w-auto min-[960px]:justify-self-start min-[960px]:min-w-[14rem]"
          onClick={() => {
            void handleSave();
          }}
        >
          Save changes
        </Button>

        {confirmDelete ? (
          <Panel role="region" aria-label="Confirm deletion" className="grid gap-3">
            <p className="font-semibold text-foreground">Delete this answer?</p>
            <p className="tapjob-supporting">
              “{answer.canonicalQuestion}” will be asked again on your next application.
              Applications already sent don’t change.
            </p>
            {deleteError !== null ? (
              <Inset role="alert" className="grid gap-2">
                <p className="flex items-center gap-1.5 text-[0.875rem] font-semibold text-destructive">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{deleteError.message}</span>
                </p>
                {deleteError.isStale ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void onReloadList();
                    }}
                  >
                    Reload latest answer
                  </Button>
                ) : null}
              </Inset>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                pending={isDeleting}
                disabled={isSaving || isCheckingStatus}
                className="flex-1 basis-36"
                onClick={() => {
                  void handleDeleteConfirm();
                }}
              >
                Delete answer
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={isDeleting}
                className="flex-1 basis-36"
                onClick={() => {
                  setConfirmDelete(false);
                  setDeleteError(null);
                  deleteOpKeyRef.current = null;
                }}
              >
                Keep it
              </Button>
            </div>
          </Panel>
        ) : (
          <Button
            type="button"
            variant="destructive"
            disabled={isSaving || isCheckingStatus || uncertainSaveOpKey !== null}
            className="min-[960px]:w-auto min-[960px]:justify-self-start min-[960px]:min-w-[14rem]"
            onClick={() => {
              setConfirmDelete(true);
              setDeleteError(null);
            }}
          >
            Delete answer
          </Button>
        )}
      </div>
    </div>
  );
}

export function SavedAnswersScreen({
  selectedMeaningKey,
  backLabel = 'Profile',
  onBack,
  onSelectMeaning,
  apiOptions,
}: SavedAnswersScreenProps) {
  const [state, setState] = useState<LoadState>({ phase: 'loading', answers: [] });

  const loadAnswers = useCallback(async () => {
    setState((prev) => ({ phase: 'loading', answers: prev.answers }));
    try {
      const response = await fetchSavedAnswers(apiOptions);
      setState({ phase: 'ready', answers: response.answers });
    } catch (error) {
      const apiErr = error instanceof AnswersApiError ? error : null;
      const unauthorized = apiErr?.status === 401;
      setState((prev) => ({
        phase: 'error',
        // Never keep cached saved answers visible after a 401 (expired/revoked session).
        answers: unauthorized ? [] : prev.answers,
        unauthorized,
        message: apiErr?.message ?? 'Could not load your saved answers.',
      }));
    }
  }, [apiOptions]);

  useEffect(() => {
    let cancelled = false;
    void fetchSavedAnswers(apiOptions)
      .then((response) => {
        if (!cancelled) {
          setState({ phase: 'ready', answers: response.answers });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          const apiErr = error instanceof AnswersApiError ? error : null;
          const unauthorized = apiErr?.status === 401;
          setState((prev) => ({
            phase: 'error',
            answers: unauthorized ? [] : prev.answers,
            unauthorized,
            message: apiErr?.message ?? 'Could not load your saved answers.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [apiOptions]);

  const answers = state.answers;
  const activeAnswer =
    selectedMeaningKey !== undefined
      ? answers.find((item) => item.meaningKey === selectedMeaningKey)
      : answers[0];
  const hasExplicitDetail = selectedMeaningKey !== undefined && activeAnswer !== undefined;
  const detailReloadError =
    state.phase === 'error' && answers.length > 0 ? state.message : null;

  const handleSelect = (meaningKey: AnswerMeaningKey | undefined) => {
    onSelectMeaning?.(meaningKey);
  };

  const handleAnswerUpdated = (updated: SavedAnswer) => {
    setState((prev) => ({
      phase: 'ready',
      answers: prev.answers.map((item) =>
        item.meaningKey === updated.meaningKey ? updated : item,
      ),
    }));
  };

  const handleAnswerDeleted = (deletedMeaningKey: AnswerMeaningKey) => {
    setState((prev) => ({
      phase: 'ready',
      answers: prev.answers.filter((item) => item.meaningKey !== deletedMeaningKey),
    }));
    handleSelect(undefined);
  };

  const ListHeadingTag = hasExplicitDetail ? 'h2' : 'h1';

  return (
    <AppShell activeSection="profile" wide>
      <div className="w-full min-w-0 grid gap-4">
        <div className={cn(hasExplicitDetail ? 'hidden' : 'block min-[1200px]:hidden')}>
          {onBack !== undefined ? (
            <button
              type="button"
              onClick={onBack}
              className="tapjob-interactive inline-flex items-center gap-1 min-h-[44px] -mt-2.5 -mb-1.5 -ml-1.5 pr-2 w-fit font-semibold text-link bg-transparent border-0 cursor-pointer hover:underline"
            >
              <ChevronLeft className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span>{backLabel}</span>
            </button>
          ) : (
            <Link
              to="/profile"
              className="tapjob-interactive inline-flex items-center gap-1 min-h-[44px] -mt-2.5 -mb-1.5 -ml-1.5 pr-2 w-fit font-semibold text-link no-underline hover:underline"
            >
              <ChevronLeft className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span>{backLabel}</span>
            </Link>
          )}
        </div>
      <div
        className={cn(
          'grid gap-4 min-[1200px]:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)] min-[1200px]:gap-8 min-[1200px]:items-start',
        )}
      >
        <section
          aria-label="Saved Answers list"
          className={cn(
            'grid gap-4 content-start min-w-0',
            hasExplicitDetail ? 'hidden min-[1200px]:grid' : 'grid',
          )}
        >
          <header className="grid gap-1">
            <ListHeadingTag tabIndex={-1} className="tapjob-page-title focus:outline-none">
              Saved Answers
            </ListHeadingTag>
            <p className="tapjob-supporting">
              Answers you’ve given on applications, kept so you aren’t asked twice. A saved answer
              never sends an application by itself.
            </p>
          </header>

          {state.phase === 'error' ? (
            <Panel role="alert" className="grid gap-3">
              <p className="font-semibold text-foreground">
                {state.unauthorized
                  ? 'Sign in to view your saved answers'
                  : 'Could not load your saved answers'}
              </p>
              <p className="tapjob-supporting">{state.message}</p>
              {!state.unauthorized ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void loadAnswers();
                  }}
                >
                  Try again
                </Button>
              ) : null}
            </Panel>
          ) : state.phase === 'loading' && answers.length === 0 ? (
            <Panel aria-busy="true" className="grid gap-3">
              <div className="h-5 w-2/3 rounded bg-muted animate-pulse" />
              <div className="h-4 w-1/3 rounded bg-muted animate-pulse" />
              <div className="h-5 w-3/4 rounded bg-muted animate-pulse" />
            </Panel>
          ) : answers.length > 0 ? (
            <ul className="bg-card border border-border rounded-[16px] overflow-hidden divide-y divide-border p-0 m-0 list-none">
              {answers.map((item) => {
                const isSelected = activeAnswer?.meaningKey === item.meaningKey;
                return (
                  <li key={item.meaningKey}>
                    <Link
                      to="/answers/$meaningKey"
                      params={{ meaningKey: item.meaningKey }}
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={(event) => {
                        if (onSelectMeaning !== undefined) {
                          event.preventDefault();
                          handleSelect(item.meaningKey);
                        }
                      }}
                      className={cn(
                        'tapjob-interactive flex items-center gap-3 px-4 py-3.5 min-h-[44px] w-full text-foreground no-underline hover:bg-muted',
                        isSelected && 'min-[1200px]:bg-muted',
                      )}
                    >
                      <span className="grid gap-0.5 flex-1 min-w-0">
                        <span className="tapjob-supporting break-words">
                          {item.canonicalQuestion}
                        </span>
                        <span className="tapjob-item-title text-foreground break-words">
                          {item.value}
                        </span>
                      </span>
                      <ChevronRight
                        className="h-5 w-5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Panel className="grid gap-1.5">
              <p className="font-semibold text-foreground">No saved answers yet</p>
              <p className="tapjob-supporting">
                When you answer a question on an application, it’s kept here.
              </p>
            </Panel>
          )}
        </section>

        <section
          aria-label="Edit Answer details"
          className={cn(
            'min-w-0 min-[1200px]:sticky min-[1200px]:top-8',
            hasExplicitDetail ? 'grid' : 'hidden min-[1200px]:grid',
          )}
        >
          {activeAnswer !== undefined ? (
            <AnswerDetailPane
              key={activeAnswer.meaningKey}
              answer={activeAnswer}
              headingLevel={hasExplicitDetail ? 'h1' : 'h2'}
              reloadError={detailReloadError}
              onBackToList={() => {
                handleSelect(undefined);
              }}
              onAnswerUpdated={handleAnswerUpdated}
              onAnswerDeleted={handleAnswerDeleted}
              onReloadList={loadAnswers}
              apiOptions={apiOptions}
            />
          ) : null}
        </section>
      </div>
      </div>
    </AppShell>
  );
}
