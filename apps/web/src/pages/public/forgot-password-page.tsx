import type { JSX } from 'react'
import { useMutation } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { Link } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { Alert, Button, buttonClasses, Input } from '@vietstar/ui'
import { ArrowLeft, MailCheck } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FormField } from '../../components/form-field'
import { requiredError } from '../../lib/validation'
import { PublicLayout } from './public-layout'

function BackToLogin() {
  const { t } = useTranslation()
  return (
    <Link to="/login" className="inline-flex items-center gap-1.5 text-label-md text-muted hover:text-foreground">
      <ArrowLeft aria-hidden className="size-3.5" />
      {t('auth.forgot.backToLogin')}
    </Link>
  )
}

export function ForgotPasswordPage(): JSX.Element {
  const { t } = useTranslation()
  const [done, setDone] = useState(false)
  const request = useMutation(AuthService.method.requestPasswordReset)

  const form = useForm({
    defaultValues: { identifier: '' },
    onSubmit: async ({ value }) => {
      // The confirmation is identical whatever happens, so the page never
      // reveals whether an account exists (even on throttling or errors).
      await request.mutateAsync({ identifier: value.identifier.trim() }).catch(() => undefined)
      setDone(true)
    },
  })

  return (
    <PublicLayout
      title={t('auth.forgot.title')}
      description={done ? undefined : t('auth.forgot.description')}
      icon={<MailCheck aria-hidden strokeWidth={1.75} />}
      aside={<BackToLogin />}
    >
      {done ? (
        <div className="space-y-4">
          <Alert tone="success">{t('auth.forgot.confirmation')}</Alert>
          <Link to="/login" className={buttonClasses('secondary', 'md', 'w-full')}>
            {t('auth.forgot.backToLogin')}
          </Link>
        </div>
      ) : (
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void form.handleSubmit()
          }}
        >
          <form.Field name="identifier" validators={{ onBlur: ({ value }) => requiredError(value, t) }}>
            {(field) => (
              <FormField id="forgot-identifier" label={t('auth.login.identifier')} required errors={field.state.meta.errors}>
                <Input
                  id="forgot-identifier"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                />
              </FormField>
            )}
          </form.Field>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <Button type="submit" className="w-full" loading={isSubmitting}>
                {isSubmitting ? t('auth.forgot.submitting') : t('auth.forgot.submit')}
              </Button>
            )}
          </form.Subscribe>
        </form>
      )}
    </PublicLayout>
  )
}
