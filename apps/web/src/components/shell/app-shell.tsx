import { Link } from '@tanstack/react-router';
import { Briefcase, FileText, Home, User } from 'lucide-react';
import type { ReactNode } from 'react';
import { useNeedsYouBadgeCount } from '../../state/dashboard-store';
import { cn } from '../ui/cn';
import { ThemeToggleButton } from '../ui/theme-toggle';

export type NavSection = 'home' | 'openings' | 'applications' | 'profile';

export interface AppShellProps {
  readonly activeSection: NavSection;
  readonly wide?: boolean;
  readonly children: ReactNode;
}

export function AppShell({ activeSection, wide = false, children }: AppShellProps) {
  const needsYouCount = useNeedsYouBadgeCount();

  return (
    <div className="tapjob-shell">
      <nav className="tapjob-nav" aria-label="Main">
        <div className="tapjob-nav-brand">
          <img
            src="/brand/logo.svg"
            alt="Tapjob"
            width={120}
            height={32}
            className="tapjob-brand-light h-8 w-auto"
          />
          <img
            src="/brand/logo-on-dark.svg"
            alt="Tapjob"
            width={120}
            height={32}
            className="tapjob-brand-dark h-8 w-auto"
          />
        </div>

        <Link
          to="/"
          aria-current={activeSection === 'home' ? 'page' : undefined}
          className="tapjob-nav-link tapjob-interactive"
        >
          <Home className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>Home</span>
          {needsYouCount > 0 ? (
            <span className="tapjob-nav-count tapjob-tabular" data-testid="nav-needs-you-count">
              <span className="sr-only">, </span>
              {needsYouCount}
              <span className="sr-only"> need you</span>
            </span>
          ) : null}
        </Link>

        <Link
          to="/openings"
          search={{ filter: 'all' }}
          aria-current={activeSection === 'openings' ? 'page' : undefined}
          className="tapjob-nav-link tapjob-interactive"
        >
          <Briefcase className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>Openings</span>
        </Link>

        <Link
          to="/applications"
          search={{ group: 'all' }}
          aria-current={activeSection === 'applications' ? 'page' : undefined}
          className="tapjob-nav-link tapjob-interactive"
        >
          <FileText className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>Applications</span>
        </Link>

        <Link
          to="/profile"
          aria-current={activeSection === 'profile' ? 'page' : undefined}
          className="tapjob-nav-link tapjob-interactive"
        >
          <User className="h-5 w-5 shrink-0" aria-hidden="true" />
          <span>Profile</span>
        </Link>

        <div className="tapjob-nav-theme">
          <ThemeToggleButton variant="nav" />
        </div>
      </nav>

      <main className={cn('tapjob-page', wide && 'tapjob-page-wide')}>{children}</main>
    </div>
  );
}
