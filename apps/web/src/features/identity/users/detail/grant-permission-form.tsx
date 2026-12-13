import { useMutation, useQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { Button, NativeSelect, notify } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../../../../components/error-alert'
import { FormField } from '../../../../components/form-field'
import { ScopeFields } from '../../../../components/scope-fields'
import { timestampFromLocalInput } from '../../../../lib/format'
import { GLOBAL_SCOPE, type ScopeValue, toScopeInit } from '../../../../lib/scope'
import { ExpiresField } from './expires-field'

export function GrantPermissionForm({ userId, onGranted }: { userId: string; onGranted: () => Promise<void> }) {
  const { t } = useTranslation()
  const catalog = useQuery(PermissionService.method.listPermissions, {})
  const grant = useMutation(PermissionService.method.grantPermission)

  const form = useForm({
    defaultValues: { code: '', scope: GLOBAL_SCOPE as ScopeValue, expiresAt: '' },
    onSubmit: async ({ value, formApi }) => {
      try {
        await grant.mutateAsync({
          userId,
          code: value.code,
          scope: toScopeInit(value.scope),
          expiresAt: timestampFromLocalInput(value.expiresAt),
        })
      } catch {
        return
      }
      formApi.reset()
      notify.success(t('users.grants.granted'))
      await onGranted()
    },
  })

  return (
    <form
      noValidate
      className="space-y-3 px-4 py-4"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <h3 className="text-headline-sm text-foreground">{t('users.grants.grant')}</h3>
      {grant.error && <ErrorAlert error={grant.error} />}
      {catalog.isError && <ErrorAlert error={catalog.error} />}
      <div className="grid items-start gap-4 md:grid-cols-[1fr_1fr_1fr_auto]">
        <form.Field name="code" validators={{ onSubmit: ({ value }) => (value ? undefined : t('validation.required')) }}>
          {(field) => (
            <FormField id="grant-code" label={t('fields.permission')} required errors={field.state.meta.errors}>
              <NativeSelect
                id="grant-code"
                className="font-mono"
                value={field.state.value}
                disabled={catalog.isPending}
                onChange={(e) => field.handleChange(e.target.value)}
              >
                <option value="">{t('users.grants.selectPermission')}</option>
                {catalog.data?.permissions.map((permission) => (
                  <option key={permission.code} value={permission.code}>
                    {permission.code}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          )}
        </form.Field>
        <form.Field name="scope">
          {(field) => <ScopeFields idPrefix="grant" value={field.state.value} onChange={field.handleChange} />}
        </form.Field>
        <form.Field name="expiresAt">
          {(field) => <ExpiresField id="grant-expires" value={field.state.value} onChange={field.handleChange} />}
        </form.Field>
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(isSubmitting) => (
            <Button type="submit" className="md:mt-[22px]" loading={isSubmitting}>
              {t('users.grants.grant')}
            </Button>
          )}
        </form.Subscribe>
      </div>
    </form>
  )
}
