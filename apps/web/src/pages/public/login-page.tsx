import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useMutation } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { Button, Input, PasswordInput, SessionExpiredBanner } from '@vietstar/ui'
import { KeyRound, LockKeyhole, ShieldCheck, Timer } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../../components/error-alert'
import { FormField } from '../../components/form-field'
import { safeRedirectTarget } from '../../lib/public-paths'
import { requiredError } from '../../lib/validation'
import { PublicFrame } from './public-layout'

export function LoginPage(): JSX.Element {
  const { t } = useTranslation()
  const { redirect, expired } = useSearch({ from: '/login' })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const login = useMutation(AuthService.method.login)

  const form = useForm({
    defaultValues: { identifier: '', password: '' },
    onSubmit: async ({ value, formApi }) => {
      try {
        await login.mutateAsync({ identifier: value.identifier.trim(), password: value.password })
      } catch {
        // Rendered from login.error below; never keep a rejected password around.
        formApi.setFieldValue('password', '')
        return
      }
      // A different user may be signing in: drop everything cached for the previous one.
      queryClient.clear()
      await navigate({ href: safeRedirectTarget(redirect), replace: true })
    },
  })

  // Sign-in failures are deliberately generic; throttling gets its own message.
  const invalid = t('auth.login.invalidCredentials')
  const overrides = {
    [Code.Unauthenticated]: invalid,
    [Code.InvalidArgument]: invalid,
    [Code.NotFound]: invalid,
    [Code.PermissionDenied]: invalid,
    [Code.FailedPrecondition]: invalid,
    [Code.ResourceExhausted]: t('auth.login.throttled'),
  }

  return (
    <PublicFrame>
      <div className="grid w-full max-w-[880px] overflow-hidden rounded-md border border-border bg-surface md:grid-cols-[1fr_1.1fr]">
        <aside className="hidden flex-col justify-between gap-8 bg-sidebar p-8 text-sidebar-foreground md:flex">
          <div className="space-y-3">
            <p className="text-label-sm text-sidebar-foreground uppercase">{t('ui.login.internalOnly')}</p>
            <p className="text-headline-lg text-sidebar-strong">{t('ui.login.panelTitle')}</p>
            <p className="text-body-md">{t('ui.login.panelBody')}</p>
          </div>
          <ul className="space-y-3 text-body-md">
            {[
              { icon: LockKeyhole, text: t('ui.login.pointSession') },
              { icon: ShieldCheck, text: t('ui.login.pointAuthorization') },
              { icon: Timer, text: t('ui.login.pointThrottle') },
            ].map(({ icon: Icon, text }) => (
              <li key={text} className="flex gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-sidebar-hover text-sidebar-strong">
                  <Icon aria-hidden className="size-4" strokeWidth={1.75} />
                </span>
                <span className="pt-1">{text}</span>
              </li>
            ))}
          </ul>
        </aside>
        <div className="space-y-5 px-6 py-8 sm:px-10">
          <div className="space-y-1">
            <span className="mb-3 flex size-9 items-center justify-center rounded-sm bg-primary-container text-on-primary-container">
              <KeyRound aria-hidden className="size-5" strokeWidth={1.75} />
            </span>
            <h1 className="text-headline-lg text-foreground">{t('auth.login.title')}</h1>
            <p className="text-body-md text-muted">{t('auth.login.subtitle')}</p>
          </div>
          {expired && !login.error && (
            <SessionExpiredBanner title={t('ui.session.expiredTitle')} description={t('ui.session.expiredBody')} />
          )}
          <form
            noValidate
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              void form.handleSubmit()
            }}
          >
            {login.error && <ErrorAlert error={login.error} overrides={overrides} />}
            <form.Field name="identifier" validators={{ onBlur: ({ value }) => requiredError(value, t) }}>
              {(field) => (
                <FormField id="login-identifier" label={t('auth.login.identifier')} required errors={field.state.meta.errors}>
                  <Input
                    id="login-identifier"
                    name="username"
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
            <form.Field name="password" validators={{ onBlur: ({ value }) => (value ? undefined : t('validation.required')) }}>
              {(field) => (
                <FormField
                  id="login-password"
                  label={t('auth.login.password')}
                  required
                  errors={field.state.meta.errors}
                  labelAside={
                    <Link to="/forgot-password" className="text-label-md text-primary hover:underline">
                      {t('auth.login.forgot')}
                    </Link>
                  }
                >
                  <PasswordInput
                    id="login-password"
                    name="password"
                    autoComplete="current-password"
                    maxLength={1024}
                    labels={{ show: t('ui.password.show'), hide: t('ui.password.hide') }}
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
                  {isSubmitting ? t('auth.login.submitting') : t('auth.login.submit')}
                </Button>
              )}
            </form.Subscribe>
          </form>
        </div>
      </div>
    </PublicFrame>
  )
}
