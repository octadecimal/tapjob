import { Moon, Sun } from 'lucide-react';
import { setTheme, toggleTheme, useTheme } from '../../state/theme-store';
import { Button } from './button';
import { cn } from './cn';

export interface ThemeToggleButtonProps {
  readonly variant?: 'compact' | 'nav';
  readonly className?: string;
}

export function ThemeToggleButton({ variant = 'compact', className }: ThemeToggleButtonProps) {
  const theme = useTheme();
  const isDark = theme === 'dark';

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-testid="theme-toggle"
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      onClick={() => {
        toggleTheme();
      }}
      className={cn(
        'bg-card text-[0.875rem]',
        variant === 'nav' && 'min-h-[48px] w-full justify-start',
        className,
      )}
    >
      {isDark ? (
        <>
          <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Light mode</span>
        </>
      ) : (
        <>
          <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Dark mode</span>
        </>
      )}
    </Button>
  );
}

export function ThemeModeSelector() {
  const theme = useTheme();

  return (
    <div
      role="group"
      aria-label="Color mode"
      className="grid grid-cols-2 gap-2"
      data-testid="theme-mode-selector"
    >
      <button
        type="button"
        data-testid="theme-option-light"
        aria-pressed={theme === 'light'}
        onClick={() => {
          setTheme('light');
        }}
        className={cn(
          'tapjob-interactive inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[12px] border-[1.5px] px-3 text-[0.875rem] font-semibold cursor-pointer select-none',
          theme === 'light'
            ? 'bg-foreground text-background border-foreground'
            : 'bg-transparent text-foreground border-border-strong hover:bg-muted',
        )}
      >
        <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Light</span>
      </button>

      <button
        type="button"
        data-testid="theme-option-dark"
        aria-pressed={theme === 'dark'}
        onClick={() => {
          setTheme('dark');
        }}
        className={cn(
          'tapjob-interactive inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[12px] border-[1.5px] px-3 text-[0.875rem] font-semibold cursor-pointer select-none',
          theme === 'dark'
            ? 'bg-foreground text-background border-foreground'
            : 'bg-transparent text-foreground border-border-strong hover:bg-muted',
        )}
      >
        <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Dark</span>
      </button>
    </div>
  );
}
