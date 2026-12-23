import { Link } from '@tanstack/react-router';
import { AppShell } from '../components/shell/app-shell';
import { Button } from '../components/ui/button';
import { Panel } from '../components/ui/panel';

export function ProfilePage() {
  return (
    <AppShell activeSection="profile">
      <header className="grid gap-1">
        <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
          Profile
        </h1>
        <p className="tapjob-supporting">
          Your saved job search profile, résumé, and preferences live here.
        </p>
      </header>

      <Panel className="grid gap-3">
        <p className="tapjob-item-title">Profile settings</p>
        <p className="tapjob-supporting">
          Editable profile steps and saved answers compose into this route.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="primary" className="sm:w-auto">
            <Link to="/">Back to Home</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/status">Service Status</Link>
          </Button>
        </div>
      </Panel>
    </AppShell>
  );
}
