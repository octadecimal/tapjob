import type { ReactNode } from 'react';
import { ThemeToggleButton } from '../../components/ui/theme-toggle';

export function TapjobWordmark({ className = 'w-[9.5rem] h-auto' }: { readonly className?: string }) {
  return (
    <svg
      className={`text-foreground ${className}`}
      viewBox="-12 38 585 216"
      role="img"
      aria-label="Tapjob"
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="20"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M22 62V165a25 25 0 0 0 25 25h10" />
        <path d="M2 110h48" />
        <circle cx="127" cy="150" r="40" />
        <path d="M167 110v80" />
        <path d="M205 110v130" />
        <circle cx="245" cy="150" r="40" />
        <path d="M323 110v105a25 25 0 0 1-25 25h-8" />
        <circle cx="401" cy="150" r="40" />
        <path d="M479 60v130" />
        <circle cx="519" cy="150" r="40" />
      </g>
      <circle cx="323" cy="72" r="13" fill="currentColor" />
      <circle cx="401" cy="150" r="14" fill="var(--primary)" />
    </svg>
  );
}

export interface IdentityEntryShellProps {
  readonly children: ReactNode;
  readonly footer: ReactNode;
}

/**
 * Matches docs/plans/mockups/iteration-1/3.html (.wiz / .hero / .wiz-foot)
 * across phone (320px+) and desktop (960px+) viewports while composing cleanly
 * inside RootLayout.
 */
export function IdentityEntryShell({ children, footer }: IdentityEntryShellProps) {
  return (
    <div className="mx-auto -mb-6 grid min-h-[calc(100dvh-2.25rem)] w-full max-w-[30rem] grid-rows-[1fr_auto] px-4 lg:mt-[calc(6vh-1.25rem)] lg:mb-0 lg:min-h-0 lg:overflow-hidden lg:rounded-[16px] lg:border lg:border-border lg:bg-card lg:px-0">
      <div className="grid content-start gap-5 pt-[8vh] pb-5 lg:px-4 lg:pt-9 lg:pb-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TapjobWordmark className="w-[7.5rem] sm:w-[9.5rem] h-auto shrink-0" />
          <ThemeToggleButton variant="compact" />
        </div>
        {children}
      </div>
      <footer className="sticky bottom-0 grid gap-1 bg-background pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] lg:static lg:bg-transparent lg:px-4 lg:pt-3 lg:pb-5">
        {footer}
      </footer>
    </div>
  );
}
