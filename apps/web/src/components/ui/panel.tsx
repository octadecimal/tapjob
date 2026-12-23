import type { HTMLAttributes } from 'react';
import { cn } from './cn';

export function Panel({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <section
      className={cn('bg-card border border-border rounded-[16px] p-4', className)}
      {...props}
    />
  );
}

export function Inset({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('bg-muted rounded-[10px] p-3', className)} {...props} />;
}
