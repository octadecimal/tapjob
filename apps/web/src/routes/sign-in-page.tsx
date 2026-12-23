import { useNavigate } from '@tanstack/react-router';
import { sanitizeReturnPath } from '@tapjob/shared';
import { Button } from '../components/ui/button';
import { Inset, Panel } from '../components/ui/panel';

export function SignInPage({ returnTo }: { readonly returnTo: string }) {
  const navigate = useNavigate();
  const safeDestination = sanitizeReturnPath(returnTo, '/');

  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-[30rem] content-center gap-4 px-4 py-8">
      <div className="flex items-center">
        <img
          src="/brand/logo.svg"
          alt="Tapjob"
          width={140}
          height={36}
          className="tapjob-brand-light h-9 w-auto"
        />
        <img
          src="/brand/logo-on-dark.svg"
          alt="Tapjob"
          width={140}
          height={36}
          className="tapjob-brand-dark h-9 w-auto"
        />
      </div>

      <Panel className="grid gap-4">
        <header className="grid gap-1">
          <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
            Welcome back
          </h1>
          <p className="tapjob-supporting">
            Continue to your Tapjob dashboard. External links and sensitive tokens are never kept in
            your return destination.
          </p>
        </header>

        <Inset className="grid gap-1">
          <span className="tapjob-label">Return destination</span>
          <code
            className="tapjob-supporting break-all text-foreground"
            data-testid="signin-return-destination"
          >
            {safeDestination}
          </code>
        </Inset>

        <Button
          type="button"
          variant="primary"
          onClick={() => {
            void navigate({ to: safeDestination, replace: true });
          }}
        >
          Continue to Tapjob
        </Button>
      </Panel>
    </main>
  );
}
