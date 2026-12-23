import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from './cn';

const buttonVariants = cva(
  'tapjob-interactive inline-flex items-center justify-center gap-2 rounded-[12px] text-[1rem] leading-[1.2] font-semibold no-underline cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 select-none text-center',
  {
    variants: {
      variant: {
        primary:
          'bg-primary text-primary-foreground border-[1.5px] border-primary hover:opacity-90',
        outline:
          'bg-transparent text-foreground border-[1.5px] border-border-strong hover:bg-muted',
        text: 'bg-transparent text-link border-[1.5px] border-transparent hover:bg-muted',
        destructive:
          'bg-transparent text-destructive border-[1.5px] border-destructive hover:bg-muted',
      },
      size: {
        default: 'min-h-[48px] px-[18px] py-[10px] w-full',
        sm: 'min-h-[44px] px-[14px] py-[8px] w-auto',
      },
    },
    defaultVariants: {
      variant: 'outline',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  readonly asChild?: boolean;
  readonly pending?: boolean;
}

export function Button({
  className,
  variant,
  size,
  asChild = false,
  pending = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  if (asChild) {
    return (
      <Slot
        className={cn(buttonVariants({ variant, size }), className)}
        aria-busy={pending || undefined}
        {...props}
      >
        {children}
      </Slot>
    );
  }

  return (
    <button
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={disabled === true || pending}
      aria-busy={pending || undefined}
      {...props}
    >
      <span className="relative inline-flex items-center justify-center gap-2">
        <span className={cn('inline-flex items-center justify-center gap-2', pending && 'invisible')}>
          {children}
        </span>
        {pending ? (
          <span
            aria-hidden="true"
            className="absolute inset-0 inline-flex items-center justify-center"
          >
            <span className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
          </span>
        ) : null}
      </span>
    </button>
  );
}
