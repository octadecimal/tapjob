import { answerMeaningKeySchema, type AnswerMeaningKey } from '@tapjob/shared';
import { createRoute, useNavigate, useParams, type AnyRoute } from '@tanstack/react-router';
import { RequireAuth, useAuthSession } from '../identity';
import type { AnswersApiOptions } from './api';
import { SavedAnswersScreen } from './saved-answers-screen';

export interface CreateAnswersRoutesOptions {
  readonly backLabel?: string;
  readonly onBack?: () => void;
  readonly apiOptions?: AnswersApiOptions;
}

export function createAnswersRoutes<TParentRoute extends AnyRoute>(
  parentRoute: TParentRoute,
  options?: CreateAnswersRoutesOptions,
) {
  function AnswersIndexRouteView() {
    const navigate = useNavigate();
    const auth = useAuthSession(false);

    return (
      <RequireAuth>
        <SavedAnswersScreen
          key={auth.participant?.participantId ?? 'anonymous'}
          backLabel={options?.backLabel ?? 'Profile'}
          {...(options?.onBack !== undefined ? { onBack: options.onBack } : {})}
          onSelectMeaning={(meaningKey) => {
            if (meaningKey === undefined) {
              void navigate({ to: '/answers' });
            } else {
              void navigate({ to: '/answers/$meaningKey', params: { meaningKey } });
            }
          }}
          {...(options?.apiOptions !== undefined ? { apiOptions: options.apiOptions } : {})}
        />
      </RequireAuth>
    );
  }

  function AnswerDetailRouteView() {
    const navigate = useNavigate();
    const auth = useAuthSession(false);
    const params = useParams({ strict: false });
    const parsed = answerMeaningKeySchema.safeParse(params.meaningKey);
    const selectedMeaningKey: AnswerMeaningKey | undefined = parsed.success
      ? parsed.data
      : undefined;

    return (
      <RequireAuth>
        <SavedAnswersScreen
          key={auth.participant?.participantId ?? 'anonymous'}
          selectedMeaningKey={selectedMeaningKey}
          backLabel={options?.backLabel ?? 'Profile'}
          {...(options?.onBack !== undefined ? { onBack: options.onBack } : {})}
          onSelectMeaning={(meaningKey) => {
            if (meaningKey === undefined) {
              void navigate({ to: '/answers' });
            } else {
              void navigate({ to: '/answers/$meaningKey', params: { meaningKey } });
            }
          }}
          {...(options?.apiOptions !== undefined ? { apiOptions: options.apiOptions } : {})}
        />
      </RequireAuth>
    );
  }

  const answersIndexRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/answers',
    component: AnswersIndexRouteView,
  });

  const answerDetailRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/answers/$meaningKey',
    component: AnswerDetailRouteView,
  });

  return [answersIndexRoute, answerDetailRoute] as const;
}
