import { Link } from '@tanstack/react-router';
import type {
  ApplicationGroup,
  ApplicationSummaryItem,
  ApplicationsListResponse,
  RecordId,
} from '@tapjob/shared';
import { AlertCircle, ChevronRight, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { fetchApplicationsList } from '../api/dashboard';
import { AppShell } from '../components/shell/app-shell';
import { Button } from '../components/ui/button';
import { Panel } from '../components/ui/panel';
import { RecordStatusChip } from '../components/ui/record-status-chip';
import { formatTimestamp, pluralize } from '../lib/format-time';
import { setNeedsYouBadgeCount } from '../state/dashboard-store';
import { ApplicationDetailPane } from './application-detail-pane';

const FILTER_OPTIONS: readonly { readonly value: ApplicationGroup; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'needs_you', label: 'Needs You' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'simulated', label: 'Simulated' },
  { value: 'closed', label: 'Closed' },
];

export interface ApplicationsWorkspaceProps {
  readonly group: ApplicationGroup;
  readonly selectedRecordId?: RecordId;
}

function ApplicationRow({
  item,
  isSelected,
}: {
  readonly item: ApplicationSummaryItem;
  readonly isSelected: boolean;
}) {
  return (
    <li>
      <Link
        to="/applications/$recordId"
        params={{ recordId: item.recordId }}
        aria-current={isSelected ? 'true' : undefined}
        className="tapjob-row tapjob-interactive"
      >
        <span className="grid gap-0.5 flex-1 min-w-0">
          <span className="tapjob-item-title break-words">{item.title}</span>
          <span className="break-words">{item.employer}</span>
          <span className="tapjob-supporting break-words">{item.summaryLine}</span>
          <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <RecordStatusChip status={item.status} />
            {item.isSimulated ? (
              <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[0.75rem] font-semibold text-foreground">
                Simulation
              </span>
            ) : null}
          </span>
        </span>
        <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Link>
    </li>
  );
}

export function ApplicationsWorkspace({ group, selectedRecordId }: ApplicationsWorkspaceProps) {
  const [data, setData] = useState<ApplicationsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchApplicationsList(group);
      setNeedsYouBadgeCount(result.needsYouCount);
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your applications.');
    } finally {
      setLoading(false);
    }
  }, [group]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchApplicationsList(group, controller.signal)
      .then((result) => {
        setNeedsYouBadgeCount(result.needsYouCount);
        setData(result);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Unable to load your applications.');
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [group]);

  const hasExplicitDetail = selectedRecordId !== undefined;
  const activeDetailId = selectedRecordId ?? data?.applications[0]?.recordId;
  const ListHeading = hasExplicitDetail ? 'h2' : 'h1';

  const renderSection = (title: string, items: readonly ApplicationSummaryItem[]) => {
    if (items.length === 0) {
      return null;
    }
    return (
      <div className="grid gap-2">
        <h2 className="tapjob-label text-muted-foreground">{title}</h2>
        <ul className="bg-card border border-border rounded-[16px] overflow-hidden divide-y divide-border">
          {items.map((item) => (
            <ApplicationRow
              key={item.recordId}
              item={item}
              isSelected={activeDetailId === item.recordId}
            />
          ))}
        </ul>
      </div>
    );
  };

  const needsYouItems =
    data?.applications.filter(
      (item) => item.status === 'needs_you' || item.status === 'ready_for_review',
    ) ?? [];
  const inProgressItems =
    data?.applications.filter((item) => item.status === 'filling') ?? [];
  const simulatedItems =
    data?.applications.filter((item) => item.status === 'simulated') ?? [];
  const closedItems =
    data?.applications.filter((item) => item.status === 'dismissed') ?? [];

  return (
    <AppShell activeSection="applications" wide>
      <div className={`tapjob-split ${hasExplicitDetail ? 'has-detail' : ''}`}>
        <section className="tapjob-pane-list" aria-label="Your Applications">
          <header className="grid gap-1">
            <ListHeading
              tabIndex={hasExplicitDetail ? undefined : -1}
              className="tapjob-page-title focus:outline-none"
            >
              Your Applications
            </ListHeading>
            <p className="tapjob-supporting tapjob-tabular">
              {data?.lastCheckedAt !== null && data?.lastCheckedAt !== undefined
                ? `Last checked ${formatTimestamp(data.lastCheckedAt)}.`
                : 'Applications and simulated runs appear here.'}
            </p>
          </header>

          {data !== null && data.needsYouCount > 0 ? (
            <Link
              to="/needs-you"
              className="tapjob-interactive flex items-center gap-3 rounded-[16px] border border-border bg-card p-4 text-foreground no-underline hover:bg-muted"
              data-testid="applications-needs-you-banner"
            >
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-muted text-warning">
                <AlertCircle className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="grid gap-0.5 flex-1 min-w-0">
                <span className="tapjob-item-title">
                  {data.needsYouCount === 1
                    ? '1 thing needs you'
                    : `${String(data.needsYouCount)} things need you`}
                </span>
                <span className="tapjob-supporting">See what’s waiting on you.</span>
              </span>
              <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
          ) : null}

          <div className="tapjob-filters" role="group" aria-label="Filter applications">
            {FILTER_OPTIONS.map((option) => (
              <Link
                key={option.value}
                to="/applications"
                search={{ group: option.value }}
                aria-pressed={group === option.value}
                className="tapjob-filter tapjob-interactive"
              >
                {option.label}
              </Link>
            ))}
          </div>

          {error !== null ? (
            <Panel role="alert" className="grid gap-3">
              <p className="tapjob-item-title text-destructive">Could not load applications</p>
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
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>Try again</span>
                </Button>
              </div>
            </Panel>
          ) : null}

          {data === null && loading ? (
            <Panel aria-busy="true" className="grid gap-3">
              <div className="h-5 w-32 rounded bg-muted" />
              <div className="h-20 w-full rounded-[10px] bg-muted" />
            </Panel>
          ) : null}

          {data?.applications.length === 0 ? (
            <Panel className="grid gap-3" data-testid="applications-empty">
              <p className="tapjob-item-title">
                {group === 'all' ? 'No applications yet' : 'No applications in this filter'}
              </p>
              <p className="tapjob-supporting">
                {group === 'all'
                  ? 'When you start an application from Openings, its progress and timeline show up here.'
                  : 'Try another filter or view all applications.'}
              </p>
              <div>
                {group === 'all' ? (
                  <Button asChild variant="primary" className="sm:w-auto">
                    <Link to="/openings" search={{ filter: 'all' }}>
                      See Openings
                    </Link>
                  </Button>
                ) : (
                  <Button asChild variant="outline" size="sm">
                    <Link to="/applications" search={{ group: 'all' }}>
                      Show all applications
                    </Link>
                  </Button>
                )}
              </div>
            </Panel>
          ) : null}

          {data !== null && data.applications.length > 0 ? (
            <div className="grid gap-4" data-testid="applications-list">
              {renderSection('Needs You', needsYouItems)}
              {renderSection('In Progress', inProgressItems)}
              {renderSection('Simulated', simulatedItems)}
              {renderSection('Closed', closedItems)}
              <p className="tapjob-supporting tapjob-tabular">
                Showing {data.applications.length}{' '}
                {pluralize(data.applications.length, 'application', 'applications')}.
              </p>
            </div>
          ) : null}
        </section>

        <section className="tapjob-pane-detail" aria-label="Application detail">
          {activeDetailId !== undefined ? (
            <ApplicationDetailPane
              recordId={activeDetailId}
              headingLevel={hasExplicitDetail ? 'h1' : 'h2'}
            />
          ) : null}
        </section>
      </div>
    </AppShell>
  );
}
