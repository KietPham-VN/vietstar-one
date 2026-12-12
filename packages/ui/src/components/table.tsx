import type { ComponentProps } from 'react'
import { cn } from '../lib/cn'

/** Bordered, horizontally scrollable container for dense tables. */
export function TableContainer({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('overflow-x-auto rounded-md border border-border bg-surface', className)} {...props} />
}

export function Table({ className, ...props }: ComponentProps<'table'>) {
  return <table className={cn('w-full caption-bottom border-collapse text-body-md', className)} {...props} />
}

export function TableHeader({ className, ...props }: ComponentProps<'thead'>) {
  return <thead className={cn('sticky top-0 z-[1] bg-surface-subtle', className)} {...props} />
}

export function TableBody({ className, ...props }: ComponentProps<'tbody'>) {
  return <tbody className={cn('[&>tr:last-child]:border-b-0', className)} {...props} />
}

export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
  return (
    <tr
      className={cn(
        'border-b border-border transition-colors duration-100 ease-out',
        'data-[state=selected]:bg-primary-container/50 [tbody_&]:hover:bg-surface-subtle/60',
        className,
      )}
      {...props}
    />
  )
}

export function TableHead({ className, ...props }: ComponentProps<'th'>) {
  return (
    <th
      className={cn('h-10 whitespace-nowrap px-4 text-left align-middle text-label-md text-muted', className)}
      {...props}
    />
  )
}

export function TableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td className={cn('h-11 px-4 py-2 align-middle text-foreground', className)} {...props} />
}

export function TableCaption({ className, ...props }: ComponentProps<'caption'>) {
  return <caption className={cn('px-4 py-2 text-left text-body-sm text-muted', className)} {...props} />
}
