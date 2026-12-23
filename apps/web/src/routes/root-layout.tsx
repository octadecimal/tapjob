import { Outlet } from '@tanstack/react-router';
import { ToastRegion } from '../components/ui/toast';

export function RootLayout() {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <main
        className="mx-auto w-full max-w-[40rem] px-4 pt-5"
        style={{ paddingBottom: 'calc(40px + env(safe-area-inset-bottom))' }}
      >
        <Outlet />
      </main>
      <ToastRegion />
    </div>
  );
}
