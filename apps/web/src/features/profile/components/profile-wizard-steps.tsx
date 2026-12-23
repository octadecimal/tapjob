import { Link, useNavigate } from '@tanstack/react-router';
import {
  formatByteSize,
  MAX_RESUME_PDF_BYTES,
  parseMustHavesText,
  RELOCATION_PREFERENCE_LABELS,
  RELOCATION_PREFERENCES,
  validateResumeFileName,
  WORKPLACE_MODE_LABELS,
  WORKPLACE_MODES,
  type OperationKey,
  type ParticipantProfile,
  type ProfileAccountSummary,
  type ProfileWizardStep,
  type RelocationPreference,
  type SaveProfileStepInput,
  type WorkplaceMode,
} from '@tapjob/shared';
import { AlertCircle, Check, CheckCircle2, FileText } from 'lucide-react';
import {
  type ChangeEvent,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useSearch } from '@tanstack/react-router';
import { Button } from '../../../components/ui/button';
import { Inset, Panel } from '../../../components/ui/panel';
import { showToast } from '../../../state/ui-store';
import {
  createOperationKey,
  deleteResumePdf,
  ProfileApiError,
  saveProfileStep,
  uploadResumePdf,
} from '../api/profile-api';
import { PROFILE_PATHS, type ProfilePath } from '../paths';
import { useProfileData } from '../state/profile-store';
import { WizardShell } from './wizard-shell';

const INPUT_CLASSES =
  'w-full min-h-[48px] rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-3 text-[1rem] leading-[1.4] font-normal text-foreground';
const TEXTAREA_CLASSES =
  'w-full min-h-[7rem] resize-y rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-3 text-[1rem] leading-[1.4] font-normal text-foreground';
const PICK_LABEL_CLASSES =
  'tapjob-interactive inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border-[1.5px] border-border-strong bg-card px-3.5 text-[0.875rem] font-semibold text-foreground has-[input:checked]:border-link has-[input:checked]:shadow-[inset_0_0_0_1px_var(--link)] has-[input:focus-visible]:outline-[3px] has-[input:focus-visible]:outline-ring has-[input:focus-visible]:outline-offset-2';

function getPreviousSetupRoute(step: ProfileWizardStep): ProfilePath {
  switch (step) {
    case 'name':
      return PROFILE_PATHS.profile;
    case 'resume':
      return PROFILE_PATHS.startName;
    case 'experience':
      return PROFILE_PATHS.startResume;
    case 'roles':
      return PROFILE_PATHS.startResume;
    case 'location':
      return PROFILE_PATHS.startRoles;
    case 'musts':
      return PROFILE_PATHS.startLocation;
  }
}

function getNextSetupRoute(step: ProfileWizardStep): ProfilePath {
  switch (step) {
    case 'name':
      return PROFILE_PATHS.startResume;
    case 'resume':
    case 'experience':
      return PROFILE_PATHS.startRoles;
    case 'roles':
      return PROFILE_PATHS.startLocation;
    case 'location':
      return PROFILE_PATHS.startMusts;
    case 'musts':
      return PROFILE_PATHS.profile;
  }
}

function InlineFieldError({ id, message }: { readonly id: string; readonly message: string | undefined }) {
  if (message === undefined) {
    return null;
  }
  return (
    <p id={id} className="flex items-center gap-1.5 text-[0.875rem] text-destructive">
      <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </p>
  );
}

interface SaveErrorBannerProps {
  readonly error: ProfileApiError;
  readonly onRetry: () => void;
  readonly onReload: () => void;
  readonly pending: boolean;
}

function SaveErrorBanner({ error, onRetry, onReload, pending }: SaveErrorBannerProps) {
  return (
    <Inset role="alert" className="grid gap-2 border border-destructive/30">
      <p className="flex items-center gap-1.5 text-[0.875rem] font-semibold text-destructive">
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{error.message}</span>
      </p>
      <div className="flex flex-wrap gap-2">
        {error.code === 'STALE_REVISION' ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            pending={pending}
            onClick={onReload}
          >
            Reload latest profile
          </Button>
        ) : error.retryable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            pending={pending}
            onClick={onRetry}
          >
            Try again
          </Button>
        ) : null}
      </div>
    </Inset>
  );
}

export function WizardStepRouteView({ step }: { readonly step: ProfileWizardStep }) {
  const rawSearch: unknown = useSearch({ strict: false });
  const mode =
    rawSearch !== null &&
    typeof rawSearch === 'object' &&
    'mode' in rawSearch &&
    rawSearch.mode === 'edit'
      ? 'edit'
      : 'setup';
  return <ProfileWizardStepPage step={step} mode={mode} />;
}

export interface ProfileWizardStepPageProps {
  readonly step: ProfileWizardStep;
  readonly mode: 'setup' | 'edit';
}

export function ProfileWizardStepPage({ step, mode }: ProfileWizardStepPageProps) {
  const { status, data, errorMessage, reload, setProfileResponse } = useProfileData();

  if (data === null) {
    if (status === 'error') {
      return (
        <Panel role="alert" className="mx-auto grid max-w-[30rem] gap-3">
          <h1 className="tapjob-page-title">Could not load your profile</h1>
          <p className="tapjob-supporting">{errorMessage ?? 'Try again in a moment.'}</p>
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              void reload();
            }}
          >
            Try again
          </Button>
        </Panel>
      );
    }

    return (
      <Panel className="mx-auto grid max-w-[30rem] gap-3" aria-busy="true">
        <div className="h-6 w-48 animate-pulse rounded bg-muted" />
        <div className="h-12 w-full animate-pulse rounded-[12px] bg-muted" />
        <div className="h-12 w-full animate-pulse rounded-[12px] bg-muted" />
      </Panel>
    );
  }

  return (
    <LoadedWizardStep
      key={`${step}:${mode}`}
      step={step}
      mode={mode}
      profile={data.profile}
      account={data.account}
      onSaved={setProfileResponse}
      onReload={reload}
    />
  );
}

interface LoadedWizardStepProps {
  readonly step: ProfileWizardStep;
  readonly mode: 'setup' | 'edit';
  readonly profile: ParticipantProfile;
  readonly account: ProfileAccountSummary;
  readonly onSaved: (response: {
    readonly profile: ParticipantProfile;
    readonly account: ProfileAccountSummary;
  }) => void;
  readonly onReload: () => Promise<void>;
}

function LoadedWizardStep({
  step,
  mode,
  profile,
  account,
  onSaved,
  onReload,
}: LoadedWizardStepProps) {
  const navigate = useNavigate();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Local transient drafts preserved across failed saves and explicit retries.
  const [firstName, setFirstName] = useState(profile.firstName);
  const [experienceSummary, setExperienceSummary] = useState(profile.experienceSummary);
  const [desiredRoles, setDesiredRoles] = useState(profile.desiredRoles);
  const [location, setLocation] = useState(profile.location);
  const [workplaceModes, setWorkplaceModes] = useState<WorkplaceMode[]>([
    ...profile.workplaceModes,
  ]);
  const [relocation, setRelocation] = useState<RelocationPreference | null>(profile.relocation);
  const [mustHavesText, setMustHavesText] = useState(profile.mustHaves.join('\n'));

  const [pending, setPending] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [saveError, setSaveError] = useState<ProfileApiError | null>(null);
  const [pendingUploadFile, setPendingUploadFile] = useState<File | null>(null);
  const [confirmRemoveResume, setConfirmRemoveResume] = useState(false);

  type RetryDescriptor =
    | {
        readonly kind: 'step';
        readonly actionKind: string;
        readonly buildPayload: (opKey: OperationKey) => SaveProfileStepInput;
      }
    | { readonly kind: 'upload'; readonly file: File }
    | { readonly kind: 'delete' };

  // Guard against double-taps and preserve the same operationKey when retrying an unchanged draft.
  const inFlightRef = useRef(false);
  const pendingOpKeyRef = useRef<OperationKey | null>(null);
  const pendingActionKindRef = useRef<string | null>(null);
  const lastRetryRef = useRef<RetryDescriptor | null>(null);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  const invalidatePendingOpKey = useCallback(() => {
    pendingOpKeyRef.current = null;
    pendingActionKindRef.current = null;
  }, []);

  const getOrCreateOpKey = useCallback((actionKind: string): OperationKey => {
    if (pendingOpKeyRef.current !== null && pendingActionKindRef.current === actionKind) {
      return pendingOpKeyRef.current;
    }
    const created = createOperationKey(`op_${actionKind}`);
    pendingOpKeyRef.current = created;
    pendingActionKindRef.current = actionKind;
    return created;
  }, []);

  const navigateAfterSave = useCallback(
    async (savedStep: ProfileWizardStep) => {
      if (mode === 'edit') {
        showToast('Saved.');
        await navigate({ to: PROFILE_PATHS.profile });
        return;
      }

      const nextPath = getNextSetupRoute(savedStep);
      if (nextPath === PROFILE_PATHS.profile) {
        showToast('Profile saved.');
      }
      await navigate({ to: nextPath });
    },
    [mode, navigate],
  );

  const runStepMutation = useCallback(
    async (actionKind: string, buildPayload: (opKey: OperationKey) => SaveProfileStepInput) => {
      if (inFlightRef.current) {
        return;
      }
      inFlightRef.current = true;
      setPending(true);
      setSaveError(null);
      setFieldErrors({});

      const opKey = getOrCreateOpKey(actionKind);
      lastRetryRef.current = { kind: 'step', actionKind, buildPayload };

      try {
        const result = await saveProfileStep(buildPayload(opKey));
        onSaved({ profile: result.profile, account: result.account });
        invalidatePendingOpKey();
        await navigateAfterSave(step);
      } catch (error: unknown) {
        if (error instanceof ProfileApiError) {
          if (error.fieldErrors !== undefined && Object.keys(error.fieldErrors).length > 0) {
            setFieldErrors(error.fieldErrors);
          } else {
            setSaveError(error);
          }
        } else {
          setSaveError(
            new ProfileApiError({
              code: 'UNKNOWN_ERROR',
              status: 0,
              message: 'Something went wrong while saving. Your changes are still here — try again.',
              retryable: true,
            }),
          );
        }
      } finally {
        inFlightRef.current = false;
        setPending(false);
      }
    },
    [getOrCreateOpKey, invalidatePendingOpKey, navigateAfterSave, onSaved, step],
  );

  const runUploadMutation = useCallback(
    async (file: File) => {
      if (inFlightRef.current) {
        return;
      }

      // Immediate client-side feedback before network transfer.
      const nameCheck = validateResumeFileName(file.name);
      if (!nameCheck.ok) {
        setSaveError(
          new ProfileApiError({
            code: 'INVALID_PDF',
            status: 400,
            message: nameCheck.message,
            retryable: false,
          }),
        );
        return;
      }
      if (file.type !== '' && file.type.toLowerCase() !== 'application/pdf') {
        setSaveError(
          new ProfileApiError({
            code: 'INVALID_PDF',
            status: 400,
            message: 'Choose a PDF file (.pdf). Other file types are not accepted.',
            retryable: false,
          }),
        );
        return;
      }
      if (file.size === 0) {
        setSaveError(
          new ProfileApiError({
            code: 'INVALID_PDF',
            status: 400,
            message: 'This file is empty. Choose a valid PDF résumé.',
            retryable: false,
          }),
        );
        return;
      }
      if (file.size > MAX_RESUME_PDF_BYTES) {
        setSaveError(
          new ProfileApiError({
            code: 'PDF_TOO_LARGE',
            status: 413,
            message: 'This PDF is too large. Choose a file that is 5 MB or smaller.',
            retryable: false,
          }),
        );
        return;
      }

      inFlightRef.current = true;
      setPending(true);
      setSaveError(null);
      setPendingUploadFile(file);

      const actionKind = `upload_${file.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'pdf'}`;
      const opKey = getOrCreateOpKey(actionKind);
      lastRetryRef.current = { kind: 'upload', file };

      try {
        const result = await uploadResumePdf({
          file,
          operationKey: opKey,
          expectedRevision: profile.revision,
          mode,
        });
        onSaved({ profile: result.profile, account: result.account });
        invalidatePendingOpKey();
        setPendingUploadFile(null);
        showToast('Résumé saved.');
        if (mode === 'edit') {
          await navigate({ to: PROFILE_PATHS.profile });
        } else {
          await navigate({ to: PROFILE_PATHS.startRoles });
        }
      } catch (error: unknown) {
        if (error instanceof ProfileApiError) {
          setSaveError(error);
        } else {
          setSaveError(
            new ProfileApiError({
              code: 'UNKNOWN_ERROR',
              status: 0,
              message: 'Could not upload your résumé. Try again.',
              retryable: true,
            }),
          );
        }
      } finally {
        inFlightRef.current = false;
        setPending(false);
      }
    },
    [getOrCreateOpKey, invalidatePendingOpKey, mode, navigate, onSaved, profile.revision],
  );

  const runDeleteResumeMutation = useCallback(async () => {
    if (inFlightRef.current) {
      return;
    }
    inFlightRef.current = true;
    setPending(true);
    setSaveError(null);

    const opKey = getOrCreateOpKey('delete_resume');
    lastRetryRef.current = { kind: 'delete' };

    try {
      const result = await deleteResumePdf({
        operationKey: opKey,
        expectedRevision: profile.revision,
      });
      onSaved({ profile: result.profile, account: result.account });
      invalidatePendingOpKey();
      setConfirmRemoveResume(false);
      showToast('Résumé removed.');
      await navigate({ to: PROFILE_PATHS.profile });
    } catch (error: unknown) {
      if (error instanceof ProfileApiError) {
        setSaveError(error);
      } else {
        setSaveError(
          new ProfileApiError({
            code: 'UNKNOWN_ERROR',
            status: 0,
            message: 'Could not remove your résumé. Try again.',
            retryable: true,
          }),
        );
      }
    } finally {
      inFlightRef.current = false;
      setPending(false);
    }
  }, [getOrCreateOpKey, invalidatePendingOpKey, navigate, onSaved, profile.revision]);

  const handleRetry = useCallback(() => {
    const retry = lastRetryRef.current;
    if (retry === null) {
      return;
    }
    if (retry.kind === 'step') {
      void runStepMutation(retry.actionKind, retry.buildPayload);
    } else if (retry.kind === 'upload') {
      void runUploadMutation(retry.file);
    } else {
      void runDeleteResumeMutation();
    }
  }, [runDeleteResumeMutation, runStepMutation, runUploadMutation]);

  const handleReloadAfterConflict = useCallback(() => {
    invalidatePendingOpKey();
    setSaveError(null);
    void onReload();
  }, [invalidatePendingOpKey, onReload]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    // Reset input value so selecting the same file again after fixing or retrying fires onChange.
    event.target.value = '';
    if (selected === undefined) {
      return;
    }
    invalidatePendingOpKey();
    void runUploadMutation(selected);
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (step === 'name') {
      const trimmed = firstName.trim();
      if (trimmed.length === 0) {
        setFieldErrors({ firstName: 'Enter your first name.' });
        return;
      }
      void runStepMutation('step_name', (operationKey) => ({
        step: 'name',
        firstName: trimmed,
        operationKey,
        expectedRevision: profile.revision,
        mode,
      }));
      return;
    }

    if (step === 'experience') {
      const trimmed = experienceSummary.trim();
      if (trimmed.length === 0) {
        setFieldErrors({ experienceSummary: 'Tell us a little about your work.' });
        return;
      }
      void runStepMutation('step_experience', (operationKey) => ({
        step: 'experience',
        experienceSummary: trimmed,
        operationKey,
        expectedRevision: profile.revision,
        mode,
      }));
      return;
    }

    if (step === 'roles') {
      const trimmed = desiredRoles.trim();
      void runStepMutation('step_roles', (operationKey) => ({
        step: 'roles',
        desiredRoles: trimmed,
        skipped: trimmed.length === 0,
        operationKey,
        expectedRevision: profile.revision,
        mode,
      }));
      return;
    }

    if (step === 'location') {
      const errors: Record<string, string> = {};
      const trimmedLocation = location.trim();
      if (trimmedLocation.length === 0) {
        errors.location = 'Enter your city or ZIP code.';
      }
      if (workplaceModes.length === 0) {
        errors.workplaceModes = 'Choose at least one kind of workplace.';
      }
      if (relocation === null) {
        errors.relocation = 'Choose whether you would move for a job.';
      }
      if (Object.keys(errors).length > 0 || relocation === null) {
        setFieldErrors(errors);
        return;
      }
      const selectedRelocation = relocation;
      void runStepMutation('step_location', (operationKey) => ({
        step: 'location',
        location: trimmedLocation,
        workplaceModes,
        relocation: selectedRelocation,
        operationKey,
        expectedRevision: profile.revision,
        mode,
      }));
      return;
    }

    if (step === 'musts') {
      const mustHaves = parseMustHavesText(mustHavesText);
      void runStepMutation('step_musts', (operationKey) => ({
        step: 'musts',
        mustHaves,
        skipped: mustHaves.length === 0,
        operationKey,
        expectedRevision: profile.revision,
        mode,
      }));
    }
  };

  const backTo: ProfilePath = mode === 'edit' ? PROFILE_PATHS.profile : getPreviousSetupRoute(step);
  const formId = `profile-step-form-${step}`;

  const toggleWorkplace = (value: WorkplaceMode) => {
    invalidatePendingOpKey();
    setFieldErrors((prev) => {
      if (prev.workplaceModes === undefined) {
        return prev;
      }
      const { workplaceModes: _ignored, ...rest } = prev;
      return rest;
    });
    setWorkplaceModes((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value],
    );
  };

  if (step === 'resume') {
    const savedResume = profile.resume;
    const hasResume = savedResume !== null;
    return (
      <WizardShell
        step="resume"
        mode={mode}
        backTo={backTo}
        footer={
          <>
            <input
              ref={fileInputRef}
              id="profile-resume-file"
              data-testid="resume-file-input"
              type="file"
              accept="application/pdf,.pdf"
              className="sr-only"
              onChange={handleFileChange}
            />
            {mode === 'setup' && hasResume ? (
              <>
                <Button
                  type="button"
                  variant="primary"
                  pending={pending}
                  onClick={() => {
                    void runStepMutation('step_resume_keep', (operationKey) => ({
                      step: 'resume',
                      action: 'keep',
                      operationKey,
                      expectedRevision: profile.revision,
                      mode,
                    }));
                  }}
                >
                  Continue
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    fileInputRef.current?.click();
                  }}
                >
                  Choose a different file
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="primary"
                  pending={pending}
                  onClick={() => {
                    fileInputRef.current?.click();
                  }}
                >
                  {hasResume ? 'Choose a different file' : 'Choose a file'}
                </Button>
                {mode === 'edit' && hasResume ? (
                  <Button asChild variant="text">
                    <Link to={PROFILE_PATHS.profile}>Keep this file</Link>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="text"
                    disabled={pending}
                    onClick={() => {
                      if (mode === 'edit') {
                        void navigate({ to: PROFILE_PATHS.profile });
                        return;
                      }
                      void runStepMutation('step_resume_skip', (operationKey) => ({
                        step: 'resume',
                        action: 'skip',
                        operationKey,
                        expectedRevision: profile.revision,
                        mode,
                      }));
                    }}
                  >
                    {mode === 'edit' ? 'Not now' : 'Skip for now'}
                  </Button>
                )}
              </>
            )}
          </>
        }
      >
        <div className="grid gap-2">
          <h1 ref={headingRef} tabIndex={-1} className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none">
            {mode === 'edit' ? 'Your résumé' : 'Add your résumé'}{' '}
            <span className="font-normal text-muted-foreground">(optional)</span>
          </h1>
          <p>A résumé saves you the most time.</p>
        </div>

        <ul className="grid gap-1">
          <li className="flex items-start gap-2.5 py-1.5">
            <Check className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
            <span>Tapjob picks jobs that match your experience.</span>
          </li>
          <li className="flex items-start gap-2.5 py-1.5">
            <Check className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
            <span>Most of each application is filled in for you.</span>
          </li>
          <li className="flex items-start gap-2.5 py-1.5">
            <Check className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
            <span>You answer fewer questions.</span>
          </li>
        </ul>

        <p className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
          <FileText className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span data-testid="resume-status-text">
            {profile.resume !== null
              ? `Added: ${profile.resume.fileName} (${formatByteSize(profile.resume.byteSize)})`
              : pendingUploadFile !== null
                ? `Selected: ${pendingUploadFile.name} (not saved yet)`
                : 'PDF file, up to 5 MB, from your phone or email'}
          </span>
        </p>

        {saveError !== null ? (
          <SaveErrorBanner
            error={saveError}
            onRetry={handleRetry}
            onReload={handleReloadAfterConflict}
            pending={pending}
          />
        ) : null}

        <div className="-my-2 flex flex-wrap gap-x-6">
          <Link
            to={PROFILE_PATHS.startExperience}
            search={mode === 'edit' ? { mode: 'edit' } : {}}
            className="inline-flex min-h-[44px] items-center font-medium text-link underline underline-offset-2"
          >
            No résumé? Tell us about your work instead
          </Link>
        </div>

        {mode === 'edit' && savedResume !== null ? (
          confirmRemoveResume ? (
            <Panel className="grid gap-3">
              <p className="font-semibold">Remove this résumé?</p>
              <p className="tapjob-supporting">
                Your saved PDF ({savedResume.fileName}) will be removed from Tapjob. You can
                upload another PDF any time.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  pending={pending}
                  onClick={() => {
                    void runDeleteResumeMutation();
                  }}
                >
                  Remove résumé
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    setConfirmRemoveResume(false);
                  }}
                >
                  Keep it
                </Button>
              </div>
            </Panel>
          ) : (
            <div>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={pending}
                onClick={() => {
                  setConfirmRemoveResume(true);
                }}
              >
                Remove résumé
              </Button>
            </div>
          )
        ) : null}
      </WizardShell>
    );
  }

  const primaryLabel =
    mode === 'edit' ? 'Save' : step === 'musts' ? 'Finish setup' : 'Continue';

  const skipAction =
    step === 'roles' ? (
      <Button
        type="button"
        variant="text"
        disabled={pending}
        onClick={() => {
          invalidatePendingOpKey();
          void runStepMutation('step_roles_skip', (operationKey) => ({
            step: 'roles',
            desiredRoles: '',
            skipped: true,
            operationKey,
            expectedRevision: profile.revision,
            mode,
          }));
        }}
      >
        {mode === 'edit' ? 'Match my experience' : 'Skip for now'}
      </Button>
    ) : step === 'musts' ? (
      <Button
        type="button"
        variant="text"
        disabled={pending}
        onClick={() => {
          invalidatePendingOpKey();
          void runStepMutation('step_musts_skip', (operationKey) => ({
            step: 'musts',
            mustHaves: [],
            skipped: true,
            operationKey,
            expectedRevision: profile.revision,
            mode,
          }));
        }}
      >
        {mode === 'edit' ? 'I have no must-haves' : 'Skip for now'}
      </Button>
    ) : null;

  return (
    <WizardShell
      step={step}
      mode={mode}
      backTo={backTo}
      footer={
        <>
          <Button type="submit" form={formId} variant="primary" pending={pending}>
            {primaryLabel}
          </Button>
          {skipAction}
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate className="grid gap-5">
        {step === 'name' ? (
          <>
            <h1 ref={headingRef} tabIndex={-1} className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none">
              What should we call you?
            </h1>
            <div className="grid gap-1.5">
              <label htmlFor="profile-first-name" className="tapjob-label">
                First name
              </label>
              <input
                id="profile-first-name"
                type="text"
                autoComplete="given-name"
                className={INPUT_CLASSES}
                value={firstName}
                aria-invalid={fieldErrors.firstName !== undefined || undefined}
                aria-describedby={
                  fieldErrors.firstName !== undefined ? 'profile-first-name-error' : undefined
                }
                onChange={(event) => {
                  setFirstName(event.target.value);
                  invalidatePendingOpKey();
                  if (fieldErrors.firstName !== undefined) {
                    setFieldErrors({});
                  }
                }}
              />
              <InlineFieldError id="profile-first-name-error" message={fieldErrors.firstName} />
            </div>
            {account.email !== null ? (
              <p className="inline-flex items-center gap-1.5 text-[0.75rem] font-semibold text-muted-foreground">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Signed in with Google as {account.email}</span>
              </p>
            ) : null}
          </>
        ) : null}

        {step === 'experience' ? (
          <>
            <div className="grid gap-2">
              <h1 ref={headingRef} tabIndex={-1} className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none">
                Tell us about your work
              </h1>
              <p>A few sentences is enough. Tapjob uses this to pick jobs for you.</p>
            </div>
            <div className="grid gap-1.5">
              <label htmlFor="profile-experience" className="tapjob-label">
                What work have you done?
              </label>
              <textarea
                id="profile-experience"
                className={TEXTAREA_CLASSES}
                value={experienceSummary}
                aria-invalid={fieldErrors.experienceSummary !== undefined || undefined}
                aria-describedby={
                  fieldErrors.experienceSummary !== undefined
                    ? 'profile-experience-error'
                    : 'profile-experience-help'
                }
                onChange={(event) => {
                  setExperienceSummary(event.target.value);
                  invalidatePendingOpKey();
                  if (fieldErrors.experienceSummary !== undefined) {
                    setFieldErrors({});
                  }
                }}
              />
              <InlineFieldError
                id="profile-experience-error"
                message={fieldErrors.experienceSummary}
              />
              <p id="profile-experience-help" className="tapjob-supporting">
                Include jobs, volunteer work, or anything you’re good at.
              </p>
            </div>
          </>
        ) : null}

        {step === 'roles' ? (
          <>
            <div className="grid gap-2">
              <h1 ref={headingRef} tabIndex={-1} className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none">
                What kind of work do you want?{' '}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </h1>
              <p>Leave this blank and Tapjob looks for jobs that match your experience.</p>
            </div>
            <div className="grid gap-1.5">
              <label htmlFor="profile-roles" className="tapjob-label">
                Jobs you’d like
              </label>
              <input
                id="profile-roles"
                type="text"
                className={INPUT_CLASSES}
                value={desiredRoles}
                aria-invalid={fieldErrors.desiredRoles !== undefined || undefined}
                aria-describedby="profile-roles-help"
                onChange={(event) => {
                  setDesiredRoles(event.target.value);
                  invalidatePendingOpKey();
                  if (fieldErrors.desiredRoles !== undefined) {
                    setFieldErrors({});
                  }
                }}
              />
              <InlineFieldError id="profile-roles-error" message={fieldErrors.desiredRoles} />
              <p id="profile-roles-help" className="tapjob-supporting">
                Use your own words. For example: cashier, warehouse, driving.
              </p>
            </div>
          </>
        ) : null}

        {step === 'location' ? (
          <>
            <h1 ref={headingRef} tabIndex={-1} className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none">
              Where can you work?
            </h1>
            <div className="grid gap-1.5">
              <label htmlFor="profile-location" className="tapjob-label">
                City or ZIP code
              </label>
              <input
                id="profile-location"
                type="text"
                autoComplete="postal-code"
                className={INPUT_CLASSES}
                value={location}
                aria-invalid={fieldErrors.location !== undefined || undefined}
                aria-describedby={
                  fieldErrors.location !== undefined ? 'profile-location-error' : undefined
                }
                onChange={(event) => {
                  setLocation(event.target.value);
                  invalidatePendingOpKey();
                  if (fieldErrors.location !== undefined) {
                    const { location: _ignored, ...rest } = fieldErrors;
                    setFieldErrors(rest);
                  }
                }}
              />
              <InlineFieldError id="profile-location-error" message={fieldErrors.location} />
            </div>

            <fieldset className="grid gap-2 border-0 p-0">
              <legend className="tapjob-label mb-1">Kind of workplace</legend>
              <div className="flex flex-wrap gap-2">
                {WORKPLACE_MODES.map((option) => (
                  <label key={option} className={PICK_LABEL_CLASSES}>
                    <input
                      type="checkbox"
                      name="workplace"
                      value={option}
                      checked={workplaceModes.includes(option)}
                      onChange={() => {
                        toggleWorkplace(option);
                      }}
                      className="h-[18px] w-[18px] accent-link"
                    />
                    <span>{WORKPLACE_MODE_LABELS[option]}</span>
                  </label>
                ))}
              </div>
              <InlineFieldError
                id="profile-workplace-error"
                message={fieldErrors.workplaceModes}
              />
            </fieldset>

            <fieldset className="grid gap-2 border-0 p-0">
              <legend className="tapjob-label mb-1">Would you move for a job?</legend>
              <div className="flex flex-wrap gap-2">
                {RELOCATION_PREFERENCES.map((option) => (
                  <label key={option} className={PICK_LABEL_CLASSES}>
                    <input
                      type="radio"
                      name="relocation"
                      value={option}
                      checked={relocation === option}
                      onChange={() => {
                        setRelocation(option);
                        invalidatePendingOpKey();
                        if (fieldErrors.relocation !== undefined) {
                          const { relocation: _ignored, ...rest } = fieldErrors;
                          setFieldErrors(rest);
                        }
                      }}
                      className="h-[18px] w-[18px] accent-link"
                    />
                    <span>{RELOCATION_PREFERENCE_LABELS[option]}</span>
                  </label>
                ))}
              </div>
              <InlineFieldError id="profile-relocation-error" message={fieldErrors.relocation} />
            </fieldset>
          </>
        ) : null}

        {step === 'musts' ? (
          <>
            <div className="grid gap-2">
              <h1 ref={headingRef} tabIndex={-1} className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none">
                Anything a job must have?{' '}
                <span className="font-normal text-muted-foreground">(optional)</span>
              </h1>
              <p>
                Tapjob treats these as rules, not wishes. A job that breaks one is left out. If a
                posting doesn’t say, we flag it so you can check.
              </p>
            </div>
            <div className="grid gap-1.5">
              <label htmlFor="profile-musts" className="tapjob-label">
                Your must-haves
              </label>
              <textarea
                id="profile-musts"
                className={TEXTAREA_CLASSES}
                value={mustHavesText}
                aria-invalid={fieldErrors.mustHaves !== undefined || undefined}
                aria-describedby="profile-musts-help"
                onChange={(event) => {
                  setMustHavesText(event.target.value);
                  invalidatePendingOpKey();
                  if (fieldErrors.mustHaves !== undefined) {
                    setFieldErrors({});
                  }
                }}
              />
              <InlineFieldError id="profile-musts-error" message={fieldErrors.mustHaves} />
              <p id="profile-musts-help" className="tapjob-supporting">
                Use your own words, one per line. For example: pay, days, hours, or work you can’t
                do.
              </p>
            </div>
          </>
        ) : null}

        {saveError !== null ? (
          <SaveErrorBanner
            error={saveError}
            onRetry={handleRetry}
            onReload={handleReloadAfterConflict}
            pending={pending}
          />
        ) : null}
      </form>
    </WizardShell>
  );
}
