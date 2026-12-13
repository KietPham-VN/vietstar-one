import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useMutation } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { Avatar, Button, Code as CodeText, DescriptionList, notify, PageHeader, Panel, PanelBody, PanelHeader, PasswordInput } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { useCurrentUser } from '../auth/current-user-context'
import { ErrorAlert } from '../components/error-alert'
import { FormField } from '../components/form-field'
import { DateTime } from '../components/date-time'
import { EffectivePermissionsTable, StatusBadge } from '../components/identity-labels'
import { LanguageSwitcher } from '../components/language-switcher'
import { confirmPasswordError, newPasswordError, PASSWORD_MAX_LENGTH } from '../lib/validation'

export function ProfilePage(): JSX.Element {
  const { t } = useTranslation()
  const { user, permissions } = useCurrentUser()
  const name = user.displayName || user.username

  return (
    <>
      <PageHeader title={t('profile.title')} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader title={t('profile.account')} />
          <PanelBody className="space-y-5">
            <div className="flex items-center gap-3">
              <Avatar name={name} className="size-10" />
              <div className="min-w-0">
                <p className="truncate text-headline-sm text-foreground">{name}</p>
                <p className="truncate text-body-md text-muted">{user.email}</p>
              </div>
            </div>
            <DescriptionList
              className="lg:grid-cols-2"
              items={[
                { term: t('fields.username'), detail: <CodeText>{user.username}</CodeText> },
                { term: t('fields.email'), detail: <CodeText>{user.email}</CodeText> },
                { term: t('fields.status'), detail: <StatusBadge status={user.status} /> },
                { term: t('fields.createdAt'), detail: <DateTime value={user.createdAt} /> },
              ]}
            />
            <div className="max-w-60 border-t border-border pt-4">
              <LanguageSwitcher showLabel id="profile-language" />
            </div>
          </PanelBody>
        </Panel>
        <ChangePasswordPanel />
        <Panel className="lg:col-span-2">
          <PanelHeader title={t('profile.effectivePermissions')} description={t('users.effective.description')} />
          <EffectivePermissionsTable permissions={permissions} emptyText={t('users.effective.empty')} className="rounded-none border-0" />
        </Panel>
      </div>
    </>
  )
}

function ChangePasswordPanel() {
  const { t } = useTranslation()
  // The CSRF interceptor stores the rotated token from ChangePasswordResponse.
  const change = useMutation(AuthService.method.changePassword)
  const labels = { show: t('ui.password.show'), hide: t('ui.password.hide') }

  const form = useForm({
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
    onSubmit: async ({ value, formApi }) => {
      try {
        await change.mutateAsync({ currentPassword: value.currentPassword, newPassword: value.newPassword })
      } catch {
        formApi.setFieldValue('currentPassword', '')
        return
      }
      formApi.reset()
      notify.success(t('profile.changePassword.success'))
    },
  })

  return (
    <Panel>
      <PanelHeader title={t('profile.changePassword.title')} description={t('profile.changePassword.description')} />
      <PanelBody>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void form.handleSubmit()
          }}
        >
          {change.error && (
            <ErrorAlert
              error={change.error}
              overrides={{
                [Code.Unauthenticated]: t('profile.changePassword.currentIncorrect'),
                [Code.PermissionDenied]: t('profile.changePassword.currentIncorrect'),
              }}
            />
          )}
          <form.Field name="currentPassword" validators={{ onBlur: ({ value }) => (value ? undefined : t('validation.required')) }}>
            {(field) => (
              <FormField id="cp-current" label={t('profile.changePassword.current')} required errors={field.state.meta.errors}>
                <PasswordInput
                  id="cp-current"
                  autoComplete="current-password"
                  maxLength={1024}
                  labels={labels}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                />
              </FormField>
            )}
          </form.Field>
          <form.Field name="newPassword" validators={{ onBlur: ({ value }) => newPasswordError(value, t) }}>
            {(field) => (
              <FormField id="cp-new" label={t('auth.newPassword')} required hint={t('validation.passwordHint')} errors={field.state.meta.errors}>
                <PasswordInput
                  id="cp-new"
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  labels={labels}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                />
              </FormField>
            )}
          </form.Field>
          <form.Field
            name="confirmPassword"
            validators={{
              onBlur: ({ value, fieldApi }) => confirmPasswordError(value, fieldApi.form.getFieldValue('newPassword'), t),
            }}
          >
            {(field) => (
              <FormField id="cp-confirm" label={t('auth.confirmPassword')} required errors={field.state.meta.errors}>
                <PasswordInput
                  id="cp-confirm"
                  autoComplete="new-password"
                  maxLength={PASSWORD_MAX_LENGTH}
                  labels={labels}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                />
              </FormField>
            )}
          </form.Field>
          <div className="flex justify-end">
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" loading={isSubmitting}>
                  {isSubmitting ? t('common.saving') : t('profile.changePassword.submit')}
                </Button>
              )}
            </form.Subscribe>
          </div>
        </form>
      </PanelBody>
    </Panel>
  )
}
