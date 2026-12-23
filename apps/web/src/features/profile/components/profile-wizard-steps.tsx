import { Link, useNavigate, useSearch } from '@tanstack/react-router';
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
  type ProfileCurrentStep,
  type ProfileResponse,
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
  'w-full min-h-[48px] rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-3 text-[1rem] leading-[1.4] font-normal text-foreground disabled:cursor-not-allowed disabled:opacity-75';
const TEXTAREA_CLASSES =
  'w-full min-h-[7rem] resize-y rounded-[12px] border-[1.5px] border-border-strong bg-card px-3 py-3 text-[1rem] leading-[1.4] font-normal text-foreground disabled:cursor-not-allowed disabled:opacity-75';
const PICK_LABEL_CLASSES =
  'tapjob-interactive inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-full border-[1.5px] border-border-strong bg-card px-3.5 text-[0.875rem] font-semibold text-foreground has-[input:checked]:border-link has-[input:checked]:shadow-[inset_0_0_0_1px_var(--link)] has-[input:focus-visible]:outline-[3px] has-[input:focus-visible]:outline-ring has-[input:focus-visible]:outline-offset-2 has-[input:disabled]:cursor-not-allowed has-[input:disabled]:opacity-75';

type FailedActionKind = 'submit' | 'skip' | 'keep' | 'upload' | 'delete';

interface FailedOperationRecord {
  readonly fingerprint: string;
  readonly operationKey: OperationKey;
}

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

function resolveCurrentStepPath(step: ProfileCurrentStep): ProfilePath {
  switch (step) {
    case 'name':
      return PROFILE_PATHS.startName;
    case 'resume':
      return PROFILE_PATHS.startResume;
    case 'experience':
      return PROFILE_PATHS.startExperience;
    case 'roles':
      return PROFILE_PATHS.startRoles;
    case 'location':
      return PROFILE_PATHS.startLocation;
    case 'musts':
      return PROFILE_PATHS.startMusts;
    case 'complete':
      return PROFILE_PATHS.profile;
  }
}

function InlineFieldError({
  id,
  message,
}: {
  readonly id: string;
  readonly message: string | undefined;
}) {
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
  const { status, data, errorMessage, reload, setProfileResponse } = useProfileData({
    refreshOnMount: mode === 'edit',
  });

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
      key={`${data.profile.participantId}:${step}:${mode}`}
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
  readonly onReload: () => Promise<ProfileResponse | null>;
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

  // Bind expectedRevision to the exact snapshot this draft was initialized from,
  // never silently advancing to a newer background-loaded revision without reconciliation.
  const [draftBaseRevision, setDraftBaseRevision] = useState(profile.revision);
  const [draftResume, setDraftResume] = useState(profile.resume);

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
  const [reloadingLatest, setReloadingLatest] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [saveError, setSaveError] = useState<ProfileApiError | null>(null);
  const [failedActionKind, setFailedActionKind] = useState<FailedActionKind | null>(null);
  const [pendingUploadFile, setPendingUploadFile] = useState<File | null>(null);
  const [confirmRemoveResume, setConfirmRemoveResume] = useState(false);

  // Guard against double-taps, lock concurrent edits via disabled controls + draftVersion,
  // and reuse an operationKey ONLY if the exact action + payload are unchanged.
  const inFlightRef = useRef(false);
  const failedOpRef = useRef<FailedOperationRecord | null>(null);
  const draftVersionRef = useRef(0);

  const controlsLocked = pending || reloadingLatest;

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [step]);

  const markDraftEdited = useCallback(() => {
    // Editing invalidates any prior operationKey and drops obsolete skip retries so
    // retries never submit a stale draft or an obsolete skip.
    draftVersionRef.current += 1;
    failedOpRef.current = null;
    setFailedActionKind((prev) => {
      if (prev === 'skip') {
        setSaveError(null);
        return null;
      }
      return prev;
    });
  }, []);

  const resolveOperationKey = useCallback((prefix: string, fingerprint: string): OperationKey => {
    const existing = failedOpRef.current;
    if (existing?.fingerprint === fingerprint) {
      return existing.operationKey;
    }
    return createOperationKey(prefix);
  }, []);

  const navigateAfterSave = useCallback(
    async (savedStep: ProfileWizardStep, updatedProfile: ParticipantProfile) => {
      if (mode === 'edit') {
        showToast('Saved.', 3000, { preserveNextNavigation: true });
        await navigate({ to: PROFILE_PATHS.profile });
        return;
      }

      if (updatedProfile.currentStep === 'complete') {
        showToast('Profile saved.', 3000, { preserveNextNavigation: true });
        await navigate({ to: PROFILE_PATHS.profile });
        return;
      }

      if (savedStep === 'musts') {
        showToast('Must-haves saved. Finish the remaining setup steps.', 3000, {
          preserveNextNavigation: true,
        });
        await navigate({ to: resolveCurrentStepPath(updatedProfile.currentStep) });
        return;
      }

      await navigate({ to: getNextSetupRoute(savedStep) });
    },
    [mode, navigate],
  );

  const executeStepMutation = useCallback(
    async (
      actionKind: 'submit' | 'skip' | 'keep',
      fingerprint: string,
      buildPayload: (operationKey: OperationKey) => SaveProfileStepInput,
    ) => {
      if (inFlightRef.current) {
        return;
      }
      inFlightRef.current = true;
      setPending(true);
      setSaveError(null);
      setFieldErrors({});

      const requestDraftVersion = draftVersionRef.current;
      const operationKey = resolveOperationKey(`op_${step}_${actionKind}`, fingerprint);

      try {
        const result = await saveProfileStep(buildPayload(operationKey));
        onSaved({ profile: result.profile, account: result.account });
        failedOpRef.current = null;
        setFailedActionKind(null);
        await navigateAfterSave(step, result.profile);
      } catch (error: unknown) {
        const draftUnchanged = draftVersionRef.current === requestDraftVersion;
        if (error instanceof ProfileApiError) {
          if (error.fieldErrors !== undefined && Object.keys(error.fieldErrors).length > 0) {
            failedOpRef.current = null;
            setFailedActionKind(null);
            setFieldErrors(error.fieldErrors);
          } else {
            if (error.retryable && draftUnchanged) {
              failedOpRef.current = { fingerprint, operationKey };
              setFailedActionKind(actionKind);
            } else {
              failedOpRef.current = null;
              setFailedActionKind(null);
            }
            setSaveError(error);
          }
        } else {
          if (draftUnchanged) {
            failedOpRef.current = { fingerprint, operationKey };
            setFailedActionKind(actionKind);
          } else {
            failedOpRef.current = null;
            setFailedActionKind(null);
          }
          setSaveError(
            new ProfileApiError({
              code: 'UNKNOWN_ERROR',
              status: 0,
              message:
                'Something went wrong while saving. Your changes are still here — try again.',
              retryable: true,
            }),
          );
        }
      } finally {
        inFlightRef.current = false;
        setPending(false);
      }
    },
    [navigateAfterSave, onSaved, resolveOperationKey, step],
  );

  const submitCurrentFormDraft = useCallback(() => {
    if (step === 'name') {
      const trimmed = firstName.trim();
      if (trimmed.length === 0) {
        setFieldErrors({ firstName: 'Enter your first name.' });
        return;
      }
      const fingerprint = JSON.stringify({
        action: 'submit',
        step: 'name',
        firstName: trimmed,
        expectedRevision: draftBaseRevision,
        mode,
      });
      void executeStepMutation('submit', fingerprint, (operationKey) => ({
        step: 'name',
        firstName: trimmed,
        operationKey,
        expectedRevision: draftBaseRevision,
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
      const fingerprint = JSON.stringify({
        action: 'submit',
        step: 'experience',
        experienceSummary: trimmed,
        expectedRevision: draftBaseRevision,
        mode,
      });
      void executeStepMutation('submit', fingerprint, (operationKey) => ({
        step: 'experience',
        experienceSummary: trimmed,
        operationKey,
        expectedRevision: draftBaseRevision,
        mode,
      }));
      return;
    }

    if (step === 'roles') {
      const trimmed = desiredRoles.trim();
      const skipped = trimmed.length === 0;
      const fingerprint = JSON.stringify({
        action: 'submit',
        step: 'roles',
        desiredRoles: trimmed,
        skipped,
        expectedRevision: draftBaseRevision,
        mode,
      });
      void executeStepMutation('submit', fingerprint, (operationKey) => ({
        step: 'roles',
        desiredRoles: trimmed,
        skipped,
        operationKey,
        expectedRevision: draftBaseRevision,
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
      const normalizedWorkplaces = [...workplaceModes];
      const fingerprint = JSON.stringify({
        action: 'submit',
        step: 'location',
        location: trimmedLocation,
        workplaceModes: normalizedWorkplaces,
        relocation: selectedRelocation,
        expectedRevision: draftBaseRevision,
        mode,
      });
      void executeStepMutation('submit', fingerprint, (operationKey) => ({
        step: 'location',
        location: trimmedLocation,
        workplaceModes: normalizedWorkplaces,
        relocation: selectedRelocation,
        operationKey,
        expectedRevision: draftBaseRevision,
        mode,
      }));
      return;
    }

    if (step === 'musts') {
      const mustHaves = parseMustHavesText(mustHavesText);
      const skipped = mustHaves.length === 0;
      const fingerprint = JSON.stringify({
        action: 'submit',
        step: 'musts',
        mustHaves,
        skipped,
        expectedRevision: draftBaseRevision,
        mode,
      });
      void executeStepMutation('submit', fingerprint, (operationKey) => ({
        step: 'musts',
        mustHaves,
        skipped,
        operationKey,
        expectedRevision: draftBaseRevision,
        mode,
      }));
    }
  }, [
    desiredRoles,
    executeStepMutation,
    experienceSummary,
    firstName,
    location,
    mode,
    mustHavesText,
    draftBaseRevision,
    relocation,
    step,
    workplaceModes,
  ]);

  const executeSkipAction = useCallback(() => {
    if (step === 'resume') {
      const fingerprint = JSON.stringify({
        action: 'skip',
        step: 'resume',
        expectedRevision: draftBaseRevision,
        mode,
      });
      void executeStepMutation('skip', fingerprint, (operationKey) => ({
        step: 'resume',
        action: 'skip',
        operationKey,
        expectedRevision: draftBaseRevision,
        mode,
      }));
      return;
    }

    if (step === 'roles') {
      const fingerprint = JSON.stringify({
        action: 'skip',
        step: 'roles',
        desiredRoles: '',
        skipped: true,
        expectedRevision: draftBaseRevision,
        mode,
      });
      void executeStepMutation('skip', fingerprint, (operationKey) => ({
        step: 'roles',
        desiredRoles: '',
        skipped: true,
        operationKey,
        expectedRevision: draftBaseRevision,
        mode,
      }));
      return;
    }

    if (step === 'musts') {
      const fingerprint = JSON.stringify({
        action: 'skip',
        step: 'musts',
        mustHaves: [],
        skipped: true,
        expectedRevision: draftBaseRevision,
        mode,
      });
      void executeStepMutation('skip', fingerprint, (operationKey) => ({
        step: 'musts',
        mustHaves: [],
        skipped: true,
        operationKey,
        expectedRevision: draftBaseRevision,
        mode,
      }));
    }
  }, [executeStepMutation, mode, draftBaseRevision, step]);

  const executeKeepResumeAction = useCallback(() => {
    const fingerprint = JSON.stringify({
      action: 'keep',
      step: 'resume',
      expectedRevision: draftBaseRevision,
      mode,
    });
    void executeStepMutation('keep', fingerprint, (operationKey) => ({
      step: 'resume',
      action: 'keep',
      operationKey,
      expectedRevision: draftBaseRevision,
      mode,
    }));
  }, [executeStepMutation, mode, draftBaseRevision]);

  const runUploadMutation = useCallback(
    async (file: File) => {
      if (inFlightRef.current) {
        return;
      }

      const nameCheck = validateResumeFileName(file.name);
      if (!nameCheck.ok) {
        failedOpRef.current = null;
        setFailedActionKind(null);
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
        failedOpRef.current = null;
        setFailedActionKind(null);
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
        failedOpRef.current = null;
        setFailedActionKind(null);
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
        failedOpRef.current = null;
        setFailedActionKind(null);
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

      const fingerprint = JSON.stringify({
        action: 'upload',
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        expectedRevision: draftBaseRevision,
        mode,
      });
      const operationKey = resolveOperationKey('op_resume_upload', fingerprint);

      try {
        const result = await uploadResumePdf({
          file,
          operationKey,
          expectedRevision: draftBaseRevision,
          mode,
        });
        onSaved({ profile: result.profile, account: result.account });
        failedOpRef.current = null;
        setFailedActionKind(null);
        setPendingUploadFile(null);
        showToast('Résumé saved.', 3000, { preserveNextNavigation: true });
        if (mode === 'edit' || result.profile.currentStep === 'complete') {
          await navigate({ to: PROFILE_PATHS.profile });
        } else {
          await navigate({ to: PROFILE_PATHS.startRoles });
        }
      } catch (error: unknown) {
        if (error instanceof ProfileApiError) {
          if (error.retryable) {
            failedOpRef.current = { fingerprint, operationKey };
            setFailedActionKind('upload');
          } else {
            failedOpRef.current = null;
            setFailedActionKind(null);
          }
          setSaveError(error);
        } else {
          failedOpRef.current = { fingerprint, operationKey };
          setFailedActionKind('upload');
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
    [mode, navigate, onSaved, draftBaseRevision, resolveOperationKey],
  );

  const runDeleteResumeMutation = useCallback(async () => {
    if (inFlightRef.current) {
      return;
    }
    inFlightRef.current = true;
    setPending(true);
    setSaveError(null);

    const fingerprint = JSON.stringify({
      action: 'delete',
      expectedRevision: draftBaseRevision,
    });
    const operationKey = resolveOperationKey('op_resume_delete', fingerprint);

    try {
      const result = await deleteResumePdf({
        operationKey,
        expectedRevision: draftBaseRevision,
      });
      onSaved({ profile: result.profile, account: result.account });
      failedOpRef.current = null;
      setFailedActionKind(null);
      setConfirmRemoveResume(false);
      showToast('Résumé removed.', 3000, { preserveNextNavigation: true });
      await navigate({ to: PROFILE_PATHS.profile });
    } catch (error: unknown) {
      if (error instanceof ProfileApiError) {
        if (error.retryable) {
          failedOpRef.current = { fingerprint, operationKey };
          setFailedActionKind('delete');
        } else {
          failedOpRef.current = null;
          setFailedActionKind(null);
        }
        setSaveError(error);
      } else {
        failedOpRef.current = { fingerprint, operationKey };
        setFailedActionKind('delete');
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
  }, [navigate, onSaved, draftBaseRevision, resolveOperationKey]);

  const handleRetry = useCallback(() => {
    if (failedActionKind === 'submit') {
      // Recomputes from current React state and allocates a new operationKey if edited.
      submitCurrentFormDraft();
      return;
    }
    if (failedActionKind === 'skip') {
      executeSkipAction();
      return;
    }
    if (failedActionKind === 'keep') {
      executeKeepResumeAction();
      return;
    }
    if (failedActionKind === 'upload' && pendingUploadFile !== null) {
      void runUploadMutation(pendingUploadFile);
      return;
    }
    if (failedActionKind === 'delete') {
      void runDeleteResumeMutation();
    }
  }, [
    executeKeepResumeAction,
    executeSkipAction,
    failedActionKind,
    pendingUploadFile,
    runDeleteResumeMutation,
    runUploadMutation,
    submitCurrentFormDraft,
  ]);

  const handleReloadAfterConflict = useCallback(async () => {
    if (inFlightRef.current || reloadingLatest) {
      return;
    }
    setReloadingLatest(true);
    try {
      const latest = await onReload();
      if (latest === null) {
        setSaveError(
          new ProfileApiError({
            code: 'STALE_REVISION',
            status: 409,
            message:
              'Could not load the latest profile yet. Your draft is still here — try reloading again.',
            retryable: false,
          }),
        );
        return;
      }

      // Explicitly reconcile the draft fields and bound base revision to the latest server snapshot.
      draftVersionRef.current += 1;
      setFirstName(latest.profile.firstName);
      setExperienceSummary(latest.profile.experienceSummary);
      setDesiredRoles(latest.profile.desiredRoles);
      setLocation(latest.profile.location);
      setWorkplaceModes([...latest.profile.workplaceModes]);
      setRelocation(latest.profile.relocation);
      setMustHavesText(latest.profile.mustHaves.join('\n'));
      setDraftBaseRevision(latest.profile.revision);
      setDraftResume(latest.profile.resume);
      setConfirmRemoveResume(false);
      setPendingUploadFile(null);
      setFieldErrors({});
      failedOpRef.current = null;
      setFailedActionKind(null);
      setSaveError(null);
    } finally {
      setReloadingLatest(false);
    }
  }, [onReload, reloadingLatest]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (controlsLocked || inFlightRef.current) {
      event.target.value = '';
      return;
    }
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (selected === undefined) {
      return;
    }
    failedOpRef.current = null;
    setFailedActionKind(null);
    void runUploadMutation(selected);
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (controlsLocked || inFlightRef.current) {
      return;
    }
    submitCurrentFormDraft();
  };

  const backTo: ProfilePath = mode === 'edit' ? PROFILE_PATHS.profile : getPreviousSetupRoute(step);
  const formId = `profile-step-form-${step}`;

  const toggleWorkplace = (value: WorkplaceMode) => {
    if (controlsLocked || inFlightRef.current) {
      return;
    }
    markDraftEdited();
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
    const savedResume = draftResume;
    const hasResume = savedResume !== null;
    return (
      <WizardShell
        step="resume"
        mode={mode}
        backTo={backTo}
        lockNavigation={controlsLocked}
        footer={
          <>
            <input
              ref={fileInputRef}
              id="profile-resume-file"
              data-testid="resume-file-input"
              type="file"
              accept="application/pdf,.pdf"
              disabled={controlsLocked}
              className="sr-only"
              onChange={handleFileChange}
            />
            {mode === 'setup' && hasResume ? (
              <>
                <Button
                  type="button"
                  variant="primary"
                  pending={pending}
                  disabled={reloadingLatest}
                  onClick={executeKeepResumeAction}
                >
                  Continue
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={controlsLocked}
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
                  disabled={reloadingLatest}
                  onClick={() => {
                    fileInputRef.current?.click();
                  }}
                >
                  {hasResume ? 'Choose a different file' : 'Choose a file'}
                </Button>
                {mode === 'edit' && hasResume ? (
                  <Button
                    type="button"
                    variant="text"
                    disabled={controlsLocked}
                    onClick={() => {
                      void navigate({ to: PROFILE_PATHS.profile });
                    }}
                  >
                    Keep this file
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="text"
                    disabled={controlsLocked}
                    onClick={() => {
                      if (mode === 'edit') {
                        void navigate({ to: PROFILE_PATHS.profile });
                        return;
                      }
                      executeSkipAction();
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
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none"
          >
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
            {savedResume !== null
              ? `Added: ${savedResume.fileName} (${formatByteSize(savedResume.byteSize)})`
              : pendingUploadFile !== null
                ? `Selected: ${pendingUploadFile.name} (not saved yet)`
                : 'PDF file, up to 5 MB, from your phone or email'}
          </span>
        </p>

        {saveError !== null ? (
          <SaveErrorBanner
            error={saveError}
            onRetry={handleRetry}
            onReload={() => {
              void handleReloadAfterConflict();
            }}
            pending={controlsLocked}
          />
        ) : null}

        <div className="-my-2 flex flex-wrap gap-x-6">
          <Link
            to={PROFILE_PATHS.startExperience}
            search={mode === 'edit' ? { mode: 'edit' } : {}}
            aria-disabled={controlsLocked || undefined}
            tabIndex={controlsLocked ? -1 : undefined}
            onClick={(event) => {
              if (controlsLocked) {
                event.preventDefault();
              }
            }}
            className="inline-flex min-h-[44px] items-center font-medium text-link underline underline-offset-2 aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            No résumé? Tell us about your work instead
          </Link>
        </div>

        {mode === 'edit' && savedResume !== null ? (
          confirmRemoveResume ? (
            <Panel className="grid gap-3">
              <p className="font-semibold">Remove this résumé?</p>
              <p className="tapjob-supporting">
                Your saved PDF ({savedResume.fileName}) will be removed from Tapjob. You can upload
                another PDF any time.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  pending={pending}
                  disabled={reloadingLatest}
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
                  disabled={controlsLocked}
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
                disabled={controlsLocked}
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

  const primaryLabel = mode === 'edit' ? 'Save' : step === 'musts' ? 'Finish setup' : 'Continue';

  const skipAction =
    step === 'roles' ? (
      <Button
        type="button"
        variant="text"
        disabled={controlsLocked}
        onClick={executeSkipAction}
      >
        {mode === 'edit' ? 'Match my experience' : 'Skip for now'}
      </Button>
    ) : step === 'musts' ? (
      <Button
        type="button"
        variant="text"
        disabled={controlsLocked}
        onClick={executeSkipAction}
      >
        {mode === 'edit' ? 'I have no must-haves' : 'Skip for now'}
      </Button>
    ) : null;

  return (
    <WizardShell
      step={step}
      mode={mode}
      backTo={backTo}
      lockNavigation={controlsLocked}
      footer={
        <>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            pending={pending}
            disabled={reloadingLatest}
          >
            {primaryLabel}
          </Button>
          {skipAction}
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate className="grid gap-5">
        {step === 'name' ? (
          <>
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none"
            >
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
                disabled={controlsLocked}
                className={INPUT_CLASSES}
                value={firstName}
                aria-invalid={fieldErrors.firstName !== undefined || undefined}
                aria-describedby={
                  fieldErrors.firstName !== undefined ? 'profile-first-name-error' : undefined
                }
                onChange={(event) => {
                  if (controlsLocked || inFlightRef.current) {
                    return;
                  }
                  setFirstName(event.target.value);
                  markDraftEdited();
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
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none"
              >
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
                disabled={controlsLocked}
                className={TEXTAREA_CLASSES}
                value={experienceSummary}
                aria-invalid={fieldErrors.experienceSummary !== undefined || undefined}
                aria-describedby={
                  fieldErrors.experienceSummary !== undefined
                    ? 'profile-experience-error'
                    : 'profile-experience-help'
                }
                onChange={(event) => {
                  if (controlsLocked || inFlightRef.current) {
                    return;
                  }
                  setExperienceSummary(event.target.value);
                  markDraftEdited();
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
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none"
              >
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
                disabled={controlsLocked}
                className={INPUT_CLASSES}
                value={desiredRoles}
                aria-invalid={fieldErrors.desiredRoles !== undefined || undefined}
                aria-describedby="profile-roles-help"
                onChange={(event) => {
                  if (controlsLocked || inFlightRef.current) {
                    return;
                  }
                  setDesiredRoles(event.target.value);
                  markDraftEdited();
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
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none"
            >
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
                disabled={controlsLocked}
                className={INPUT_CLASSES}
                value={location}
                aria-invalid={fieldErrors.location !== undefined || undefined}
                aria-describedby={
                  fieldErrors.location !== undefined ? 'profile-location-error' : undefined
                }
                onChange={(event) => {
                  if (controlsLocked || inFlightRef.current) {
                    return;
                  }
                  setLocation(event.target.value);
                  markDraftEdited();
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
                      disabled={controlsLocked}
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
                      disabled={controlsLocked}
                      checked={relocation === option}
                      onChange={() => {
                        if (controlsLocked || inFlightRef.current) {
                          return;
                        }
                        setRelocation(option);
                        markDraftEdited();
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
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="tapjob-page-title !outline-none focus:!outline-none focus-visible:!outline-none"
              >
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
                disabled={controlsLocked}
                className={TEXTAREA_CLASSES}
                value={mustHavesText}
                aria-invalid={fieldErrors.mustHaves !== undefined || undefined}
                aria-describedby="profile-musts-help"
                onChange={(event) => {
                  if (controlsLocked || inFlightRef.current) {
                    return;
                  }
                  setMustHavesText(event.target.value);
                  markDraftEdited();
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
            onReload={() => {
              void handleReloadAfterConflict();
            }}
            pending={controlsLocked}
          />
        ) : null}
      </form>
    </WizardShell>
  );
}
