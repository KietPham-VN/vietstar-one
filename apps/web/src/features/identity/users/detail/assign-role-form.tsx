import { useMutation, useQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { Button, NativeSelect, notify } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../../../../components/error-alert'
import { FormField } from '../../../../components/form-field'
import { ScopeFields } from '../../../../components/scope-fields'
import { timestampFromLocalInput } from '../../../../lib/format'
import { GLOBAL_SCOPE, type ScopeValue, toScopeInit } from '../../../../lib/scope'
import { ExpiresField } from './expires-field'

export function AssignRoleForm({ userId, onAssigned }: { userId: string; onAssigned: () => Promise<void> }) {
  const { t } = useTranslation()
  const roles = useQuery(RoleService.method.listRoles, {})
  const assign = useMutation(RoleService.method.assignRole)

  const form = useForm({
    defaultValues: { roleId: '', scope: GLOBAL_SCOPE as ScopeValue, expiresAt: '' },
    onSubmit: async ({ value, formApi }) => {
      try {
        await assign.mutateAsync({
          userId,
          roleId: value.roleId,
          scope: toScopeInit(value.scope),
          expiresAt: timestampFromLocalInput(value.expiresAt),
        })
      } catch {
        return
      }
      formApi.reset()
      notify.success(t('users.assignments.assigned'))
      await onAssigned()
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
      <h3 className="text-headline-sm text-foreground">{t('users.assignments.assign')}</h3>
      {assign.error && <ErrorAlert error={assign.error} />}
      {roles.isError && <ErrorAlert error={roles.error} />}
      <div className="grid items-start gap-4 md:grid-cols-[1fr_1fr_1fr_auto]">
        <form.Field name="roleId" validators={{ onSubmit: ({ value }) => (value ? undefined : t('validation.required')) }}>
          {(field) => (
            <FormField id="assign-role" label={t('fields.role')} required errors={field.state.meta.errors}>
              <NativeSelect
                id="assign-role"
                value={field.state.value}
                disabled={roles.isPending}
                onChange={(e) => field.handleChange(e.target.value)}
              >
                <option value="">{t('users.assignments.selectRole')}</option>
                {roles.data?.roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          )}
        </form.Field>
        <form.Field name="scope">
          {(field) => <ScopeFields idPrefix="assign" value={field.state.value} onChange={field.handleChange} />}
        </form.Field>
        <form.Field name="expiresAt">
          {(field) => <ExpiresField id="assign-expires" value={field.state.value} onChange={field.handleChange} />}
        </form.Field>
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(isSubmitting) => (
            <Button type="submit" className="md:mt-[22px]" loading={isSubmitting}>
              {t('users.assignments.assign')}
            </Button>
          )}
        </form.Subscribe>
      </div>
    </form>
  )
}
