import { Link } from '@tanstack/react-router';
import type { DashboardOverviewResponse, RecordEventType } from '@tapjob/shared';
import {
  AlertCircle,
  Briefcase,
  Check,
  ChevronRight,
  Clock,
  Mail,
  Pencil,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { fetchDashboardOverview } from '../api/dashboard';
import { AppShell } from '../components/shell/app-shell';
import { Button } from '../components/ui/button';
import { Inset, Panel } from '../components/ui/panel';
import { TapTargetIcon } from '../components/ui/record-status-chip';
import { formatTimestamp, formatTodayHeading, pluralize } from '../lib/format-time';
import { setNeedsYouBadgeCount } from '../state/dashboard-store';
import { showToast } from '../state/ui-store';

type HomeLoadState =
  | { readonly phase: 'loading'; readonly data: DashboardOverviewResponse | null }
  | { readonly phase: 'ready'; readonly data: DashboardOverviewResponse }
  | {
      readonly phase: 'error';
      readonly data: DashboardOverviewResponse | null;
      readonly message: string;
    };

function ActivityIcon({ eventType }: { readonly eventType: RecordEventType }) {
  switch (eventType) {
    case 'lead_saved':
    case 'lead_verified':
    case 'lead_rechecked':
    case 'lead_restored':
      return <Briefcase className="h-4 w-4" aria-hidden="true" />;
    case 'receipt_recorded':
      return <Mail className="h-4 w-4" aria-hidden="true" />;
    case 'attempt_paused':
    case 'review_invalidated':
    case 'attempt_invalidated':
      return <AlertCircle className="h-4 w-4" aria-hidden="true" />;
    case 'simulation_completed':
    case 'attempt_resumed':
      return <Check className="h-4 w-4" aria-hidden="true" />;
    case 'attempt_started':
    case 'attempt_restarted':
    case 'review_ready':
      return <Pencil className="h-4 w-4" aria-hidden="true" />;
    default:
      return <Clock className="h-4 w-4" aria-hidden="true" />;
  }
}

export function HomePage() {
  const [state, setState] = useState<HomeLoadState>({ phase: 'loading', data: null });

  const load = useCallback(async (announceRefresh: boolean) => {
    setState((prev) => ({ phase: 'loading', data: prev.data }));
    try {
      const overview = await fetchDashboardOverview();
      setNeedsYouBadgeCount(overview.summary.needsYou);
      setState({ phase: 'ready', data: overview });
      if (announceRefresh) {
        showToast('Dashboard refreshed.');
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unable to load your dashboard right now.';
      setState((prev) => ({ phase: 'error', data: prev.data, message }));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchDashboardOverview(controller.signal)
      .then((overview) => {
        setNeedsYouBadgeCount(overview.summary.needsYou);
        setState({ phase: 'ready', data: overview });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        const message =
          error instanceof Error ? error.message : 'Unable to load your dashboard right now.';
        setState((prev) => ({ phase: 'error', data: prev.data, message }));
      });
    return () => {
      controller.abort();
    };
  }, []);

  const data = state.data;
  const isPending = state.phase === 'loading';
  const greetingName = data?.participant.displayName ?? 'there';

  return (
    <AppShell activeSection="home" wide>
      <header className="grid gap-1">
        <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
          Hello, {greetingName}
        </h1>
        <p className="tapjob-supporting">{formatTodayHeading()}</p>
      </header>

      {state.phase === 'error' ? (
        <Panel role="alert" className="grid gap-3" data-testid="home-error">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
            <div className="grid gap-1">
              <p className="tapjob-item-title text-destructive">Could not load your dashboard</p>
              <p className="tapjob-supporting">{state.message}</p>
            </div>
          </div>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              pending={isPending}
              onClick={() => {
                void load(true);
              }}
            >
              Try again
            </Button>
          </div>
        </Panel>
      ) : null}

      {data === null && isPending ? (
        <Panel aria-busy="true" className="grid gap-3" data-testid="home-loading">
          <div className="h-5 w-40 rounded bg-muted" />
          <div className="h-16 w-full rounded-[10px] bg-muted" />
          <div className="grid grid-cols-2 gap-3">
            <div className="h-20 rounded-[10px] bg-muted" />
            <div className="h-20 rounded-[10px] bg-muted" />
          </div>
        </Panel>
      ) : null}

      {data?.counts.total === 0 ? (
        <Panel className="grid gap-4" data-testid="home-empty">
          <div className="grid gap-1">
            <h2 className="tapjob-section-title">Your job search starts here</h2>
            <p className="tapjob-supporting">
              Saved openings, paused steps that need you, and your application history will appear
              here once you start searching. Nothing is ever sent without your say-so.
            </p>
          </div>
          <Inset className="grid gap-1">
            <p className="tapjob-label">Nothing needs you right now</p>
            <p className="tapjob-supporting">
              Check your profile details or browse Openings when ready.
            </p>
          </Inset>
          <div className="flex flex-wrap gap-3">
            <Button asChild variant="primary" className="sm:w-auto">
              <Link to="/openings" search={{ filter: 'all' }}>
                Go to Openings
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to="/profile">Review Profile</Link>
            </Button>
          </div>
        </Panel>
      ) : null}

      {data !== null && data.counts.total > 0 ? (
        <>
          {data.isStale ? (
            <Panel role="status" className="flex flex-wrap items-center justify-between gap-3" data-testid="home-stale-notice">
              <div className="flex items-start gap-2.5">
                <Clock className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
                <div className="grid gap-0.5">
                  <p className="tapjob-item-title">
                    {data.staleCount === 1
                      ? '1 item may be out of date'
                      : `${String(data.staleCount)} items may be out of date`}
                  </p>
                  <p className="tapjob-supporting tapjob-tabular">
                    Oldest check{' '}
                    {data.oldestCheckedAt !== null
                      ? formatTimestamp(data.oldestCheckedAt)
                      : 'earlier'}
                    {data.lastCheckedAt !== null && data.lastCheckedAt !== data.oldestCheckedAt
                      ? ` · Latest check ${formatTimestamp(data.lastCheckedAt)}`
                      : ''}
                    .
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                pending={isPending}
                onClick={() => {
                  void load(true);
                }}
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Refresh</span>
              </Button>
            </Panel>
          ) : null}

          <div className="tapjob-home-grid">
            <div className="grid gap-4">
              <h2 className="tapjob-label text-muted-foreground -mb-2">Needs You</h2>
              {data.needsYou.length > 0 ? (
                <ul
                  className="bg-card border border-border rounded-[16px] overflow-hidden divide-y divide-border"
                  data-testid="home-needs-you-list"
                >
                  {data.needsYou.map((item) => (
                    <li key={item.recordId}>
                      <Link to="/needs-you" className="tapjob-row tapjob-interactive">
                        <span className="text-warning shrink-0">
                          {item.status === 'ready_for_review' ? (
                            <TapTargetIcon className="h-5 w-5" />
                          ) : (
                            <AlertCircle className="h-5 w-5" aria-hidden="true" />
                          )}
                        </span>
                        <span className="grid gap-0.5 flex-1 min-w-0">
                          <span className="tapjob-item-title break-words">{item.headline}</span>
                          <span className="tapjob-supporting tapjob-tabular break-words">
                            {item.whereToContinue === 'here'
                              ? 'Answer here'
                              : 'Continue in ChatGPT'}
                            {' · Checked '}
                            {formatTimestamp(item.lastCheckedAt)}
                            {item.isStale ? ' · May be out of date' : ''}
                          </span>
                        </span>
                        <ChevronRight
                          className="h-5 w-5 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <Panel className="flex items-center gap-3" data-testid="home-needs-you-empty">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-muted text-success">
                    <Check className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="grid gap-0.5">
                    <p className="tapjob-item-title">Nothing needs you right now</p>
                    <p className="tapjob-supporting">
                      Tapjob lets you know when something is waiting on you.
                    </p>
                  </div>
                </Panel>
              )}

              <h2 className="tapjob-label text-muted-foreground -mb-2">Your Progress</h2>
              <ul className="grid grid-cols-2 gap-3" data-testid="home-progress-stats">
                <li>
                  <Link
                    to="/openings"
                    search={{ filter: 'all' }}
                    className="tapjob-interactive grid gap-0.5 min-h-[44px] rounded-[16px] border border-border bg-card p-4 text-foreground no-underline hover:bg-muted"
                  >
                    <span className="tapjob-page-title tapjob-tabular" data-testid="stat-openings">
                      {data.summary.openingsSaved}
                    </span>
                    <span className="tapjob-supporting">
                      {pluralize(data.summary.openingsSaved, 'opening saved', 'openings saved')}
                    </span>
                  </Link>
                </li>
                <li>
                  <Link
                    to="/applications"
                    search={{ group: 'in_progress' }}
                    className="tapjob-interactive grid gap-0.5 min-h-[44px] rounded-[16px] border border-border bg-card p-4 text-foreground no-underline hover:bg-muted"
                  >
                    <span className="tapjob-page-title tapjob-tabular" data-testid="stat-in-progress">
                      {data.summary.inProgress}
                    </span>
                    <span className="tapjob-supporting">in progress</span>
                  </Link>
                </li>
                <li>
                  <Link
                    to="/applications"
                    search={{ group: 'simulated' }}
                    className="tapjob-interactive grid gap-0.5 min-h-[44px] rounded-[16px] border border-border bg-card p-4 text-foreground no-underline hover:bg-muted"
                  >
                    <span className="tapjob-page-title tapjob-tabular" data-testid="stat-simulated">
                      {data.summary.simulated}
                    </span>
                    <span className="tapjob-supporting">simulated</span>
                  </Link>
                </li>
                <li>
                  <Link
                    to="/applications"
                    search={{ group: 'simulated' }}
                    className="tapjob-interactive grid gap-0.5 min-h-[44px] rounded-[16px] border border-border bg-card p-4 text-foreground no-underline hover:bg-muted"
                  >
                    <span className="tapjob-page-title tapjob-tabular" data-testid="stat-receipts">
                      {data.summary.receiptsTracked}
                    </span>
                    <span className="tapjob-supporting">
                      {pluralize(
                        data.summary.receiptsTracked,
                        'receipt tracked',
                        'receipts tracked',
                      )}
                    </span>
                  </Link>
                </li>
              </ul>
            </div>

            <div className="grid gap-4">
              <h2 className="tapjob-label text-muted-foreground -mb-2">Recent Activity</h2>
              <Panel>
                {data.recentActivity.length > 0 ? (
                  <ol className="tapjob-timeline" data-testid="home-recent-activity">
                    {data.recentActivity.slice(0, 6).map((item) => (
                      <li key={item.eventId}>
                        <span className="tapjob-timeline-dot">
                          <ActivityIcon eventType={item.eventType} />
                        </span>
                        <span className="grid gap-0.5 min-w-0">
                          <Link
                            to="/applications/$recordId"
                            params={{ recordId: item.recordId }}
                            className="text-foreground no-underline hover:underline break-words"
                          >
                            {item.summary}
                          </Link>
                          <span className="tapjob-supporting tapjob-tabular">
                            {formatTimestamp(item.occurredAt)}
                            {item.isSimulated ? ' · Simulation' : ''}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="tapjob-supporting">No recent activity recorded yet.</p>
                )}
              </Panel>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="tapjob-supporting tapjob-tabular" data-testid="home-last-checked">
                  Last checked{' '}
                  {data.lastCheckedAt !== null ? formatTimestamp(data.lastCheckedAt) : 'never'}.
                </p>
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  pending={isPending}
                  onClick={() => {
                    void load(true);
                  }}
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>Check again</span>
                </Button>
              </div>
            </div>
          </div>

          <div className="tapjob-actionbar">
            {data.summary.openingsSaved > 0 ? (
              <Button asChild variant="primary" className="tapjob-actionbar-btn">
                <Link to="/openings" search={{ filter: 'all' }}>
                  {data.summary.openingsSaved === 1
                    ? 'See 1 opening'
                    : `See ${String(data.summary.openingsSaved)} openings`}
                </Link>
              </Button>
            ) : (
              <Button asChild variant="primary" className="tapjob-actionbar-btn">
                <Link to="/applications" search={{ group: 'all' }}>
                  See Your Applications
                </Link>
              </Button>
            )}
          </div>
        </>
      ) : null}
    </AppShell>
  );
}
