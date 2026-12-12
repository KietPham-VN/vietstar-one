import { Code } from '@connectrpc/connect'
import { Alert, Button } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { connectCode, errorMessageKey } from '../lib/errors'

export interface ErrorAlertProps {
  error: unknown
  /** Translated text to show instead of the generic message for specific codes. */
  overrides?: Partial<Record<Code, string>>
  className?: string
}

/** Shows a translated message chosen by the error's status code. */
export function ErrorAlert({ error, overrides, className }: ErrorAlertProps) {
  const { t } = useTranslation()
  if (error == null) return null
  const code = connectCode(error)
  const message = (code !== undefined && overrides?.[code]) || t(errorMessageKey(error))
  return (
    <Alert
      tone="error"
      className={className}
      action={
        code === Code.Aborted && (
          <Button variant="link" size="sm" onClick={() => window.location.reload()}>
            {t('common.reload')}
          </Button>
        )
      }
    >
      {message}
    </Alert>
  )
}
