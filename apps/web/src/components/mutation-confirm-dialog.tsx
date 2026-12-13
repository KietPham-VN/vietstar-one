import { ConfirmDialog, type ConfirmDialogProps } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from './error-alert'

/** The part of a TanStack mutation the dialog reads. */
export interface ConfirmableMutation {
  isPending: boolean
  error: unknown
  reset: () => void
}

interface MutationConfirmDialogProps
  extends Omit<ConfirmDialogProps, 'onOpenChange' | 'cancelLabel' | 'pending'> {
  mutation: ConfirmableMutation
  /** Called when the user dismisses the dialog; the mutation is reset first. */
  onClose: () => void
}

/**
 * A confirmation that runs a mutation: shows its progress and its error, and
 * clears the error when the user dismisses it, so reopening starts clean.
 */
export function MutationConfirmDialog({ mutation, onClose, children, ...props }: MutationConfirmDialogProps) {
  const { t } = useTranslation()
  return (
    <ConfirmDialog
      {...props}
      cancelLabel={t('common.cancel')}
      pending={mutation.isPending}
      onOpenChange={(open) => {
        if (!open) {
          mutation.reset()
          onClose()
        }
      }}
    >
      {children}
      {mutation.error != null && <ErrorAlert error={mutation.error} className="mt-3" />}
    </ConfirmDialog>
  )
}
