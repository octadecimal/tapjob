import {
  createRoute,
  Link,
  useParams,
  useSearch,
  type AnyRootRoute,
} from '@tanstack/react-router';
import { openingsFilterSchema, recordIdSchema, snapshotIdSchema } from '@tapjob/shared';
import { Button } from '../../components/ui/button';
import { Panel } from '../../components/ui/panel';
import { DismissedOpeningsPage } from './dismissed-page';
import { OpeningsWorkspace } from './openings-workspace';
import { ReadySetReviewPage } from './ready-set-review-page';

export function createOpeningsRoutes<TParentRoute extends AnyRootRoute>(
  parentRoute: TParentRoute,
) {
  const openingsRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/openings',
    validateSearch: (search: Record<string, unknown>) => openingsFilterSchema.parse(search),
    component: function OpeningsRouteComponent() {
      const search = useSearch({ strict: false });
      const { filter } = openingsFilterSchema.parse(search);
      return <OpeningsWorkspace filter={filter} />;
    },
  });

  const dismissedOpeningsRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/openings/dismissed',
    component: DismissedOpeningsPage,
  });

  const readySetReviewRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/openings/review/$snapshotId',
    component: function ReadySetReviewRouteComponent() {
      const params = useParams({ strict: false });
      const parsed = snapshotIdSchema.safeParse(params.snapshotId);
      if (!parsed.success) {
        return (
          <div className="mx-auto grid max-w-[40rem] gap-4">
            <Panel role="alert" className="grid gap-3">
              <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                Review Not Found
              </h1>
              <p className="tapjob-supporting">
                That ready-set snapshot reference is not valid. Start a fresh review from Openings.
              </p>
              <div>
                <Button asChild variant="primary" size="sm">
                  <Link to="/openings" search={{ filter: 'all' }}>
                    Back to Openings
                  </Link>
                </Button>
              </div>
            </Panel>
          </div>
        );
      }
      return <ReadySetReviewPage snapshotId={parsed.data} />;
    },
  });

  const openingDetailRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/openings/$recordId',
    validateSearch: (search: Record<string, unknown>) => openingsFilterSchema.parse(search),
    component: function OpeningDetailRouteComponent() {
      const params = useParams({ strict: false });
      const search = useSearch({ strict: false });
      const { filter } = openingsFilterSchema.parse(search);
      const parsed = recordIdSchema.safeParse(params.recordId);
      if (!parsed.success) {
        return (
          <div className="mx-auto grid max-w-[40rem] gap-4">
            <Panel role="alert" className="grid gap-3">
              <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                Opening Not Found
              </h1>
              <p className="tapjob-supporting">
                That opening reference is not valid. Choose an opening from your list.
              </p>
              <div>
                <Button asChild variant="primary" size="sm">
                  <Link to="/openings" search={{ filter: 'all' }}>
                    Back to Openings
                  </Link>
                </Button>
              </div>
            </Panel>
          </div>
        );
      }
      return <OpeningsWorkspace filter={filter} selectedRecordId={parsed.data} />;
    },
  });

  return [
    openingsRoute,
    dismissedOpeningsRoute,
    readySetReviewRoute,
    openingDetailRoute,
  ] as const;
}
