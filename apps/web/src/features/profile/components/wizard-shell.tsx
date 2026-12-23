import { Link } from '@tanstack/react-router';
import {
  getProfileProgressIndex,
  PROFILE_PROGRESS_STEPS,
  type ProfileWizardStep,
} from '@tapjob/shared';
import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ProfilePath } from '../paths';

export interface WizardShellProps {
  readonly step: ProfileWizardStep;
  readonly mode: 'setup' | 'edit';
  readonly backTo: ProfilePath;
  readonly backLabel?: string;
  readonly lockNavigation?: boolean;
  readonly children: ReactNode;
  readonly footer: ReactNode;
}

export function WizardShell({
  step,
  mode,
  backTo,
  backLabel = 'Back',
  lockNavigation = false,
  children,
  footer,
}: WizardShellProps) {
  const stepNumber = getProfileProgressIndex(step);
  const totalSteps = PROFILE_PROGRESS_STEPS.length;
  const percent = Math.round((stepNumber / totalSteps) * 100);

  return (
    <main className="min-h-dvh px-4 py-3">
      <div
        className="mx-auto grid min-h-[calc(100dvh-60px)] w-full max-w-[30rem] grid-rows-[auto_1fr_auto] min-[960px]:mt-[4vh] min-[960px]:min-h-0 min-[960px]:overflow-hidden min-[960px]:rounded-[16px] min-[960px]:border min-[960px]:border-border min-[960px]:bg-card"
        data-testid={`wizard-step-${step}`}
      >
        <header className="flex min-h-[52px] items-center gap-2 px-1 pt-1 min-[960px]:px-4 min-[960px]:pt-3">
          <Link
            to={backTo}
            aria-label={backLabel}
            aria-disabled={lockNavigation || undefined}
            tabIndex={lockNavigation ? -1 : undefined}
            onClick={(event) => {
              if (lockNavigation) {
                event.preventDefault();
              }
            }}
            className="tapjob-interactive grid h-11 w-11 shrink-0 place-items-center rounded-[12px] !text-foreground hover:bg-muted aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            <ChevronLeft className="h-5 w-5" aria-hidden="true" />
          </Link>
          <div className="grid flex-1 gap-1.5 pr-2">
            {mode === 'edit' ? (
              <span className="tapjob-supporting">Editing your profile</span>
            ) : (
              <>
                <span className="tapjob-supporting tapjob-tabular">
                  Step {stepNumber} of {totalSteps}
                </span>
                <div
                  className="h-1.5 overflow-hidden rounded-full bg-muted"
                  aria-hidden="true"
                >
                  <span
                    className="block h-full rounded-full bg-foreground"
                    style={{ width: `${String(percent)}%` }}
                  />
                </div>
              </>
            )}
          </div>
        </header>

        <div className="grid content-start gap-5 py-5 min-[960px]:px-4">{children}</div>

        <footer
          className="sticky bottom-0 grid gap-1 bg-background pt-3 min-[960px]:static min-[960px]:bg-transparent min-[960px]:px-4 min-[960px]:pb-5"
          style={{ paddingBottom: 'calc(12px + env(safe-area-inset-bottom))' }}
        >
          {footer}
        </footer>
      </div>
    </main>
  );
}
