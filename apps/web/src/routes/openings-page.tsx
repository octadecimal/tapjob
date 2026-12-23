import { Link } from '@tanstack/react-router';
import type { OpeningsFilter } from '@tapjob/shared';
import { AppShell } from '../components/shell/app-shell';
import { Button } from '../components/ui/button';
import { Panel } from '../components/ui/panel';

const FILTER_LABELS: Record<OpeningsFilter, string> = {
  all: 'All openings',
  ready: 'Ready to apply',
  check_first: 'Check first',
};

export function OpeningsPage({ filter }: { readonly filter: OpeningsFilter }) {
  return (
    <AppShell activeSection="openings">
      <header className="grid gap-1">
        <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
          Openings
        </h1>
        <p className="tapjob-supporting">
          Filter: {FILTER_LABELS[filter]}. Saving a job here does not apply to it.
        </p>
      </header>

      <div className="tapjob-filters" role="group" aria-label="Filter openings">
        {(['all', 'ready', 'check_first'] as const).map((value) => (
          <Link
            key={value}
            to="/openings"
            search={{ filter: value }}
            activeOptions={{ exact: true, includeSearch: true }}
            aria-current={filter === value ? 'page' : undefined}
            className="tapjob-filter tapjob-interactive"
          >
            {FILTER_LABELS[value]}
          </Link>
        ))}
      </div>

      <Panel className="grid gap-3">
        <p className="tapjob-item-title">Openings workspace</p>
        <p className="tapjob-supporting">
          Saved openings and ready-set review connect here through the shared route tree.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="primary" className="sm:w-auto">
            <Link to="/">Back to Home</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/applications" search={{ group: 'all' }}>
              See Your Applications
            </Link>
          </Button>
        </div>
      </Panel>
    </AppShell>
  );
}
