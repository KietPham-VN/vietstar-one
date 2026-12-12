import type { JSX } from 'react'
import { useMutation } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { UserService } from '@vietstar/api-client/identity/users'
import { Alert, Button, buttonClasses, Input, PageHeader, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../../components/error-alert'
import { FormField } from '../../components/form-field'
import { useIdempotencyKey } from '../../lib/idempotency'
import { invalidateServices } from '../../lib/invalidate'
import { emailError, usernameError } from '../../lib/validation'

export function UserCreatePage(): JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const create = useMutation(UserService.method.createUser)
  const idempotency = useIdempotencyKey()

  const form = useForm({
    defaultValues: { username: '', email: '', displayName: '' },
    onSubmit: async ({ value }) => {
      const input = {
        username: value.username.trim(),
        email: value.email.trim().toLowerCase(),
        displayName: value.displayName.trim(),
      }
      const idempotencyKey = idempotency.keyFor(JSON.stringify(input))
      let userId: string | undefined
      try {
        const res = await create.mutateAsync({ ...input, idempotencyKey })
        idempotency.settle()
        userId = res.user?.id
      } catch (error) {
        idempotency.settle(error)
        return
      }
      await invalidateServices(queryClient, UserService)
      if (userId) {
        await navigate({ to: '/admin/users/$userId', params: { userId }, search: { created: true } })
      } else {
        await navigate({ to: '/admin/users' })
      }
    },
  })

  return (
    <>
      <PageHeader title={t('users.create.title')} description={t('users.create.description')} />
      <Panel className="max-w-3xl">
        <PanelHeader title={t('ui.users.accountInfo')} />
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void form.handleSubmit()
          }}
        >
          <PanelBody className="space-y-4">
            {create.error && <ErrorAlert error={create.error} />}
            <div className="grid gap-4 sm:grid-cols-2">
              <form.Field name="username" validators={{ onBlur: ({ value }) => usernameError(value, t) }}>
                {(field) => (
                  <FormField
                    id="new-username"
                    label={t('fields.username')}
                    required
                    hint={t('users.create.usernameHint')}
                    errors={field.state.meta.errors}
                  >
                    <Input
                      id="new-username"
                      className="font-mono"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={64}
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                    />
                  </FormField>
                )}
              </form.Field>
              <form.Field name="displayName" validators={{ onBlur: ({ value }) => (value.trim() ? undefined : t('validation.required')) }}>
                {(field) => (
                  <FormField id="new-display-name" label={t('fields.displayName')} required errors={field.state.meta.errors}>
                    <Input
                      id="new-display-name"
                      autoComplete="off"
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                    />
                  </FormField>
                )}
              </form.Field>
              <form.Field name="email" validators={{ onBlur: ({ value }) => emailError(value, t) }}>
                {(field) => (
                  <FormField id="new-email" label={t('fields.email')} required errors={field.state.meta.errors} className="sm:col-span-2">
                    <Input
                      id="new-email"
                      type="email"
                      autoComplete="off"
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                    />
                  </FormField>
                )}
              </form.Field>
            </div>
            <Alert tone="info">{t('ui.users.activationNote')}</Alert>
          </PanelBody>
          <div className="flex justify-end gap-2 border-t border-border bg-surface-subtle/50 px-4 py-3">
            <Link to="/admin/users" className={buttonClasses('secondary')}>
              {t('common.cancel')}
            </Link>
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(isSubmitting) => (
                <Button type="submit" loading={isSubmitting}>
                  {t('users.create.submit')}
                </Button>
              )}
            </form.Subscribe>
          </div>
        </form>
      </Panel>
    </>
  )
}
