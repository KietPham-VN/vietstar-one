import { Code } from '@connectrpc/connect'
import { Alert, Button } from '@vietstar/ui'
import { connectCode, errorMessage } from '../lib/errors'

export interface ErrorAlertProps {
  error: unknown
  /** Text to show instead of the generic message for specific codes. */
  overrides?: Partial<Record<Code, string>>
  className?: string
}

/** Shows a Vietnamese message chosen by the error's status code. */
export function ErrorAlert({ error, overrides, className }: ErrorAlertProps) {
  if (error == null) return null
  const code = connectCode(error)
  const message = (code !== undefined && overrides?.[code]) || errorMessage(error)
  return (
    <Alert
      tone="error"
      className={className}
      action={
        code === Code.Aborted && (
          <Button variant="link" size="sm" onClick={() => window.location.reload()}>
            Tải lại trang
          </Button>
        )
      }
    >
      {message}
    </Alert>
  )
}
