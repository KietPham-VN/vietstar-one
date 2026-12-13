import { Alert, Button } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import type { EditBaseline } from '../lib/edit-baseline'

/** Warns that the record changed elsewhere while this form had unsaved edits. */
export function ChangedElsewhereAlert({ baseline, className }: { baseline: EditBaseline; className?: string }) {
  const { t } = useTranslation()
  if (!baseline.changedElsewhere) return null
  return (
    <Alert
      tone="warning"
      className={className}
      title={t('common.changedElsewhereTitle')}
      action={
        <Button variant="secondary" size="sm" onClick={baseline.discard}>
          {t('common.discardChanges')}
        </Button>
      }
    >
      {t('common.changedElsewhereBody')}
    </Alert>
  )
}
