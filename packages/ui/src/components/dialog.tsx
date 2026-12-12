import { X } from 'lucide-react'
import { AlertDialog as AlertDialogPrimitive, Dialog as DialogPrimitive } from 'radix-ui'
import type { ReactNode } from 'react'
import { cn } from '../lib/cn'
import { Button } from './button'

const overlayClasses = 'fixed inset-0 z-50 bg-overlay data-[state=open]:animate-fade-in'
const panelClasses = cn(
  'fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2',
  'rounded-md border border-border bg-surface shadow-overlay',
  'data-[state=open]:animate-surface-in focus-visible:outline-none',
)

export interface DialogProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** Accessible label of the close button, translated by the caller. */
  closeLabel: string
  size?: 'sm' | 'md' | 'lg'
}

const sizes = { sm: 'max-w-sm', md: 'max-w-md', lg: 'max-w-xl' }

/** Modal dialog: focus is trapped and restored, Escape and the backdrop close it. */
export function Dialog({ open, onClose, title, description, children, footer, closeLabel, size = 'md' }: DialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={overlayClasses} />
        <DialogPrimitive.Content
          className={cn(panelClasses, sizes[size])}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
            <div className="space-y-1">
              <DialogPrimitive.Title className="text-headline-sm text-foreground">{title}</DialogPrimitive.Title>
              {description && (
                <DialogPrimitive.Description className="text-body-md text-muted">{description}</DialogPrimitive.Description>
              )}
            </div>
            <DialogPrimitive.Close asChild>
              <Button variant="ghost" size="icon" aria-label={closeLabel} className="-mr-2 -mt-1">
                <X aria-hidden />
              </Button>
            </DialogPrimitive.Close>
          </div>
          {children && <div className="px-5 py-4">{children}</div>}
          {footer && <div className="flex justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description: ReactNode
  confirmLabel: ReactNode
  cancelLabel: ReactNode
  onConfirm: () => void
  /** Destructive actions use the error color. */
  destructive?: boolean
  pending?: boolean
  children?: ReactNode
}

/** `alertdialog` confirmation for destructive or irreversible actions. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  destructive,
  pending,
  children,
}: ConfirmDialogProps) {
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Overlay className={overlayClasses} />
        <AlertDialogPrimitive.Content className={cn(panelClasses, 'max-w-md')}>
          <div className="space-y-2 px-5 pt-5 pb-4">
            <AlertDialogPrimitive.Title className="text-headline-sm text-foreground">{title}</AlertDialogPrimitive.Title>
            <AlertDialogPrimitive.Description className="text-body-md text-muted">{description}</AlertDialogPrimitive.Description>
            {children}
          </div>
          <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
            <AlertDialogPrimitive.Cancel asChild>
              <Button variant="secondary" size="sm">
                {cancelLabel}
              </Button>
            </AlertDialogPrimitive.Cancel>
            <Button
              variant={destructive ? 'destructive' : 'primary'}
              size="sm"
              loading={pending}
              onClick={(event) => {
                event.preventDefault()
                onConfirm()
              }}
            >
              {confirmLabel}
            </Button>
          </div>
        </AlertDialogPrimitive.Content>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  )
}

export interface DrawerProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** Accessible label of the close button, translated by the caller. */
  closeLabel: string
  side?: 'right' | 'left'
  className?: string
}

/** Slide-over drawer (480–560px) for quick edits and inspectors; also the mobile navigation. */
export function Drawer({ open, onClose, title, description, children, footer, closeLabel, side = 'right', className }: DrawerProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={overlayClasses} />
        <DialogPrimitive.Content
          className={cn(
            'fixed inset-y-0 z-50 flex w-full max-w-[520px] flex-col border-border bg-surface shadow-overlay focus-visible:outline-none',
            side === 'right'
              ? 'right-0 border-l data-[state=open]:animate-drawer-in'
              : 'left-0 border-r data-[state=open]:animate-drawer-in-left',
            className,
          )}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
            <div className="space-y-1">
              <DialogPrimitive.Title className="text-headline-sm text-foreground">{title}</DialogPrimitive.Title>
              {description && (
                <DialogPrimitive.Description className="text-body-md text-muted">{description}</DialogPrimitive.Description>
              )}
            </div>
            <DialogPrimitive.Close asChild>
              <Button variant="ghost" size="icon" aria-label={closeLabel} className="-mr-2 -mt-1">
                <X aria-hidden />
              </Button>
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
          {footer && <div className="flex justify-end gap-2 border-t border-border px-5 py-3">{footer}</div>}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
