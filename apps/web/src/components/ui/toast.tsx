import { useToastMessage } from '../../state/ui-store';

export function ToastRegion() {
  const message = useToastMessage();
  if (message === null) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="tapjob-toast pointer-events-none fixed inset-x-4 bottom-[calc(76px+env(safe-area-inset-bottom))] min-[960px]:bottom-6 z-50 mx-auto flex max-w-[26rem] justify-center"
    >
      <div className="rounded-[12px] bg-foreground px-4 py-3 text-[0.875rem] font-semibold text-background shadow-md">
        {message}
      </div>
    </div>
  );
}
