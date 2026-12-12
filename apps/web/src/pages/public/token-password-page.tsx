import { Code } from '@connectrpc/connect'
import { Link } from '@tanstack/react-router'
import { Alert, buttonClasses } from '@vietstar/ui'
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../../components/error-alert'
import { PublicLayout } from './public-layout'
import { SetPasswordForm } from './set-password-form'

export interface TokenPasswordPageProps {
  token: string
  title: string
  description: string
  submitLabel: string
  successText: string
  invalidTokenText: string
  missingTokenText: string
  idPrefix: string
  icon: ReactNode
  submit: (input: { token: string; newPassword: string }) => Promise<unknown>
}

/** Shared screen for activation and password reset links. */
export function TokenPasswordPage(props: TokenPasswordPageProps) {
  const { t } = useTranslation()
  const [error, setError] = useState<unknown>(null)
  const [done, setDone] = useState(false)

  let body
  if (done) {
    body = (
      <div className="space-y-4">
        <Alert tone="success">{props.successText}</Alert>
        <Link to="/login" className={buttonClasses('primary', 'md', 'w-full')}>
          {t('auth.goToLogin')}
        </Link>
      </div>
    )
  } else if (!props.token) {
    body = (
      <div className="space-y-4">
        <Alert tone="error">{props.missingTokenText}</Alert>
        <Link to="/login" className={buttonClasses('secondary', 'md', 'w-full')}>
          {t('auth.goToLogin')}
        </Link>
      </div>
    )
  } else {
    body = (
      <div className="space-y-4">
        {error != null && (
          <ErrorAlert
            error={error}
            overrides={{
              [Code.NotFound]: props.invalidTokenText,
              [Code.Unauthenticated]: props.invalidTokenText,
              [Code.FailedPrecondition]: props.invalidTokenText,
              [Code.PermissionDenied]: props.invalidTokenText,
            }}
          />
        )}
        <SetPasswordForm
          idPrefix={props.idPrefix}
          submitLabel={props.submitLabel}
          onSubmit={async (newPassword) => {
            setError(null)
            try {
              await props.submit({ token: props.token, newPassword })
              setDone(true)
            } catch (e) {
              setError(e)
            }
          }}
        />
      </div>
    )
  }

  return (
    <PublicLayout title={props.title} description={done ? undefined : props.description} icon={props.icon}>
      {body}
    </PublicLayout>
  )
}
