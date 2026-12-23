import {
  createRoute,
  Link,
  useParams,
  useSearch,
  type AnyRootRoute,
} from '@tanstack/react-router';
import { recordIdSchema, snapshotIdSchema, type SnapshotId } from '@tapjob/shared';
import { AppShell } from '../../components/shell/app-shell';
import { Button } from '../../components/ui/button';
import { Panel } from '../../components/ui/panel';
import { RequireAuth, useAuthSession } from '../identity';
import { FormReviewPage } from './form-review-page';

interface FormReviewSearch {
  readonly snapshotId?: SnapshotId;
  readonly snapshotVersion?: number;
}

function validateFormReviewSearch(search: Record<string, unknown>): FormReviewSearch {
  const parsedSnap = snapshotIdSchema.safeParse(search.snapshotId);
  const rawVer = search.snapshotVersion;
  const parsedVer =
    typeof rawVer === 'number' && Number.isInteger(rawVer) && rawVer > 0
      ? rawVer
      : typeof rawVer === 'string' && /^\d+$/.test(rawVer) && Number(rawVer) > 0
        ? Number(rawVer)
        : undefined;

  return {
    ...(parsedSnap.success ? { snapshotId: parsedSnap.data } : {}),
    ...(parsedVer !== undefined ? { snapshotVersion: parsedVer } : {}),
  };
}

export function createFormsRoutes<TParentRoute extends AnyRootRoute>(
  parentRoute: TParentRoute,
) {
  const formReviewRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/applications/$recordId/review',
    validateSearch: validateFormReviewSearch,
    component: function FormReviewRouteComponent() {
      const auth = useAuthSession(false);
      const params = useParams({ strict: false });
      const search = useSearch({ strict: false });
      const validatedSearch = validateFormReviewSearch(search);
      const parsedRecord = recordIdSchema.safeParse(params.recordId);

      if (!parsedRecord.success) {
        return (
          <RequireAuth>
            <AppShell activeSection="applications">
              <Panel role="alert" className="grid gap-3">
                <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                  Form Review Not Found
                </h1>
                <p className="tapjob-supporting">
                  That application reference is not valid. Choose an application from Your
                  Applications.
                </p>
                <div>
                  <Button asChild variant="primary" size="sm">
                    <Link to="/applications" search={{ group: 'all' }}>
                      Back to Applications
                    </Link>
                  </Button>
                </div>
              </Panel>
            </AppShell>
          </RequireAuth>
        );
      }

      return (
        <RequireAuth>
          <FormReviewPage
            key={`${auth.participant?.participantId ?? 'anonymous'}:${parsedRecord.data}`}
            recordId={parsedRecord.data}
            {...(validatedSearch.snapshotId !== undefined
              ? { snapshotId: validatedSearch.snapshotId }
              : {})}
            {...(validatedSearch.snapshotVersion !== undefined
              ? { snapshotVersion: validatedSearch.snapshotVersion }
              : {})}
          />
        </RequireAuth>
      );
    },
  });

  return [formReviewRoute] as const;
}
