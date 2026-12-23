import { Outlet } from '@tanstack/react-router';
import {
  useFocusPageHeading,
  useSanitizeLocationSecrets,
} from '../hooks/use-navigation-effects';
import { ToastRegion } from '../components/ui/toast';

export function RootLayout() {
  useSanitizeLocationSecrets();
  useFocusPageHeading();

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <Outlet />
      <ToastRegion />
    </div>
  );
}
