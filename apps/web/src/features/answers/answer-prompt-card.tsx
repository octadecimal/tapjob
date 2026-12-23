import {
  MAX_ANSWER_VALUE_LENGTH,
  type AnswerMeaningKey,
  type AnswerQuestionContext,
  type OperationKey,
  type SavedAnswer,
  type SubmitAnswerResponse,
} from '@tapjob/shared';
import { AlertCircle, Pencil } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { showToast } from '../../state/ui-store';
import {
  AnswersApiError,
  createAnswerOperationKey,
  deleteSavedAnswer,
  fetchAnswerOperationStatus,
  submitAnswer,
  type AnswersApiOptions,
} from './api';

export interface AnswerPromptCardProps {
  readonly question: string;
  readonly meaningKey?: AnswerMeaningKey | undefined;
  readonly questionContext?: AnswerQuestionContext | undefined;
  readonly expectedRevision?: number | undefined;
  readonly jobTitle?: string | undefined;
  readonly employer?: string | undefined;
  /**
   * One-off ("Don't save") answers stay strictly in Slice 9's live in-memory form
   * attempt. Keep false until a live Slice 9 attempt consumer is attached so the UI
   * never misleads the participant into believing a non-saved value can resume later.
   */
  readonly allowOneOffHandoff?: boolean;
  readonly onAccepted?: (result: SubmitAnswerResponse) => void;
  readonly onDeletedAfterCommit?: (meaningKey: AnswerMeaningKey) => void;
  readonly apiOptions?: AnswersApiOptions | undefined;
}

/**
 * Reusable Needs You answer-acceptance card seam for Slice 4 / Slice 9 composition.
 * Explains automatic saving, honors "Don't save this answer" before persistence,
 * locks controls while submitting or during uncertain-save readback, checks operation
 * status before retrying or changing to opt-out, and truthfully offers deletion if an
 * uncertain save already committed.
 */
export function AnswerPromptCard({
  question,
  meaningKey,
  questionContext,
  expectedRevision,
  jobTitle,
  employer,
  allowOneOffHandoff = false,
  onAccepted,
  onDeletedAfterCommit,
  apiOptions,
}: AnswerPromptCardProps) {
  const inputId = useId();
  const checkboxId = useId();
  const [draft, setDraft] = useState('');
  const [dontSave, setDontSave] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uncertainOpKey, setUncertainOpKey] = useState<OperationKey | null>(null);
  const [isCheckingStatus, setIsCheckingStatus] = useState(false);
  const [committedAnswer, setCommittedAnswer] = useState<SavedAnswer | null>(null);
  const [isDeletingCommitted, setIsDeletingCommitted] = useState(false);
  const opKeyRef = useRef<OperationKey | null>(null);

  const isLocked =
    isSubmitting ||
    isCheckingStatus ||
    uncertainOpKey !== null ||
    committedAnswer !== null ||
    isDeletingCommitted;

  const oneOffUnavailable = dontSave && !allowOneOffHandoff;

  const handleSubmit = async () => {
    if (isLocked || oneOffUnavailable) {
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
    setSubmitError(null);
    setIsSubmitting(true);

    opKeyRef.current ??= createAnswerOperationKey('submit');
    const opKey = opKeyRef.current;

    try {
      const response = await submitAnswer(
        {
          ...(meaningKey !== undefined ? { meaningKey } : {}),
          question,
          ...(questionContext !== undefined ? { context: questionContext } : {}),
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          value: trimmed,
          save: !dontSave,
          operationKey: opKey,
        },
        apiOptions,
      );
      opKeyRef.current = null;
      setUncertainOpKey(null);
      showToast(response.persisted ? 'Answer saved.' : 'Answer used once. Not saved.');
      onAccepted?.(response);
    } catch (error) {
      const apiErr = error instanceof AnswersApiError ? error : null;
      if (!dontSave && apiErr?.isUncertainWrite()) {
        setUncertainOpKey(opKey);
        setSubmitError(apiErr.message);
      } else {
        setSubmitError(
          apiErr?.message ?? 'Could not submit your answer. Your draft is still here.',
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCheckSaveStatus = async () => {
    if (uncertainOpKey === null || isCheckingStatus) {
      return;
    }
    setIsCheckingStatus(true);
    try {
      const status = await fetchAnswerOperationStatus(uncertainOpKey, apiOptions);
      if (status.status === 'not_found') {
        setUncertainOpKey(null);
        setSubmitError('Your answer was not saved yet. You can try again or choose Don’t save.');
      } else if (status.status === 'committed' && status.answer !== null) {
        opKeyRef.current = null;
        setUncertainOpKey(null);
        setSubmitError(null);
        setCommittedAnswer(status.answer);
        onAccepted?.({
          outcome: 'saved',
          persisted: true,
          answer: status.answer,
          replayed: true,
          invalidatedRecordIds: status.invalidatedRecordIds,
        });
      } else {
        opKeyRef.current = null;
        setUncertainOpKey(null);
        setSubmitError('That save already ran and was later updated or removed.');
      }
    } catch (error) {
      const apiErr = error instanceof AnswersApiError ? error : null;
      setSubmitError(apiErr?.message ?? 'Could not check save status. Try again.');
    } finally {
      setIsCheckingStatus(false);
    }
  };

  const handleDeleteCommitted = async () => {
    if (committedAnswer === null || isDeletingCommitted) {
      return;
    }
    setIsDeletingCommitted(true);
    setSubmitError(null);
    try {
      await deleteSavedAnswer(
        committedAnswer.meaningKey,
        {
          expectedRevision: committedAnswer.revision,
          confirmed: true,
          operationKey: createAnswerOperationKey('delete'),
        },
        apiOptions,
      );
      const removedKey = committedAnswer.meaningKey;
      setCommittedAnswer(null);
      showToast('Answer deleted.');
      onDeletedAfterCommit?.(removedKey);
    } catch (error) {
      const apiErr = error instanceof AnswersApiError ? error : null;
      setSubmitError(apiErr?.message ?? 'Could not delete the saved answer. Try again.');
    } finally {
      setIsDeletingCommitted(false);
    }
  };

  return (
    <Panel className="grid gap-4">
      <span className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
        <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>Answer here</span>
      </span>

      <div className="grid gap-2">
        {jobTitle !== undefined && employer !== undefined ? (
          <p className="text-foreground">
            <strong className="font-semibold">{jobTitle}</strong> at {employer} asks:
          </p>
        ) : null}

        <div className="grid gap-1.5">
          <label htmlFor={inputId} className="tapjob-label text-foreground">
            {question}
          </label>
          <input
            id={inputId}
            type="text"
            maxLength={MAX_ANSWER_VALUE_LENGTH}
            disabled={isLocked}
            value={draft}
            onChange={(event) => {
              if (isLocked) {
                return;
              }
              setDraft(event.target.value);
              opKeyRef.current = null;
              if (
                validationError !== null &&
                event.target.value.trim().length > 0 &&
                event.target.value.trim().length <= MAX_ANSWER_VALUE_LENGTH
              ) {
                setValidationError(null);
              }
              if (submitError !== null) {
                setSubmitError(null);
              }
            }}
            aria-invalid={validationError !== null ? 'true' : undefined}
            aria-describedby={validationError !== null ? `${inputId}-error` : undefined}
            className="w-full min-h-[48px] rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-3 text-[1rem] leading-[1.4] text-foreground disabled:opacity-60 disabled:bg-muted"
          />
          {validationError !== null ? (
            <p
              id={`${inputId}-error`}
              role="alert"
              className="flex items-center gap-1.5 text-[0.875rem] text-destructive"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{validationError}</span>
            </p>
          ) : null}
        </div>
      </div>

      <label
        htmlFor={checkboxId}
        className="tapjob-interactive flex items-start gap-3 rounded-[12px] border-[1.5px] border-border-strong bg-card p-3.5 min-h-[48px] cursor-pointer hover:bg-muted"
      >
        <input
          id={checkboxId}
          type="checkbox"
          disabled={isLocked}
          checked={dontSave}
          onChange={(event) => {
            if (isLocked) {
              return;
            }
            setDontSave(event.target.checked);
            opKeyRef.current = null;
            setSubmitError(null);
          }}
          className="mt-0.5 h-[22px] w-[22px] shrink-0 accent-link disabled:opacity-60"
        />
        <span className="grid gap-0.5">
          <strong className="font-semibold text-foreground">Don’t save this answer</strong>
          <span className="tapjob-supporting">
            Otherwise it’s kept in Saved Answers so you aren’t asked again.
          </span>
        </span>
      </label>

      {oneOffUnavailable ? (
        <Inset role="status" className="grid gap-1">
          <p className="text-[0.875rem] text-foreground">
            One-off answers aren’t saved and are only used during a live form attempt in ChatGPT.
          </p>
        </Inset>
      ) : null}

      {committedAnswer !== null ? (
        <Inset role="status" className="grid gap-2">
          <p className="text-[0.875rem] font-semibold text-foreground">
            Your answer was already saved (“{committedAnswer.value}”).
          </p>
          <p className="tapjob-supporting">
            If you meant to opt out instead, you can delete the saved answer right now.
          </p>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            pending={isDeletingCommitted}
            onClick={() => {
              void handleDeleteCommitted();
            }}
          >
            Delete saved answer
          </Button>
        </Inset>
      ) : null}

      {submitError !== null ? (
        <Inset role="alert" className="grid gap-2">
          <p className="flex items-center gap-1.5 text-[0.875rem] font-semibold text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{submitError}</span>
          </p>
          {uncertainOpKey !== null ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              pending={isCheckingStatus}
              onClick={() => {
                void handleCheckSaveStatus();
              }}
            >
              Check whether it saved
            </Button>
          ) : !oneOffUnavailable ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void handleSubmit();
              }}
            >
              Try again
            </Button>
          ) : null}
        </Inset>
      ) : null}

      <Button
        type="button"
        variant="outline"
        pending={isSubmitting}
        disabled={isLocked || oneOffUnavailable}
        onClick={() => {
          void handleSubmit();
        }}
      >
        {dontSave ? 'Use answer once' : 'Save answer'}
      </Button>
    </Panel>
  );
}
