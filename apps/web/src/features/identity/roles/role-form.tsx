import { useMutation, useQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { type Role, RoleService } from '@vietstar/api-client/identity/roles'
import { Button, buttonClasses, Input, notify, Panel, PanelBody, PanelHeader, Textarea } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ChangedElsewhereAlert } from '../../../components/changed-elsewhere'
import { useEditBaseline } from '../../../lib/edit-baseline'
import { useCan } from '../../../auth/current-user-context'
import { ErrorAlert } from '../../../components/error-alert'
import { MutationConfirmDialog } from '../../../components/mutation-confirm-dialog'
import { useConfirmTarget } from '../../../components/use-confirm-target'
import { FormField } from '../../../components/form-field'
import { useIdempotencyKey } from '../../../lib/idempotency'
import { invalidateServices } from '../../../lib/invalidate'
import { P } from '../../../lib/permissions'
import { requiredError } from '../../../lib/validation'
import { extraPermissionCodes, roleReadOnly } from './role-access'
import { RoleHeader } from './role-header'
import { RolePermissionsPanel } from './role-permissions-panel'

/** Create (no `role`) or edit form: details plus the permission matrix over the server catalog. */
export function RoleForm({ role }: { role?: Role }) {
  const { t } = useTranslation()
  const can = useCan()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const catalog = useQuery(PermissionService.method.listPermissions, {})
  const create = useMutation(RoleService.method.createRole)
  const update = useMutation(RoleService.method.updateRole)
  const remove = useMutation(RoleService.method.deleteRole)
  const idempotency = useIdempotencyKey()
  const deleting = useConfirmTarget<true>()

  const isNew = role === undefined
  const readOnly = roleReadOnly(role, can)
  const mutationError = isNew ? create.error : update.error

  const refresh = () => invalidateServices(queryClient, RoleService, PermissionService, AuthService)

  const saved = {
    name: role?.name ?? '',
    description: role?.description ?? '',
    permissionCodes: role ? [...role.permissionCodes] : ([] as string[]),
  }
  const form = useForm({
    defaultValues: saved,
    onSubmitMeta: { expectedVersion: 0n },
    onSubmit: async ({ value, meta }) => {
      const input = {
        name: value.name.trim(),
        description: value.description.trim(),
        permissionCodes: [...value.permissionCodes].sort(),
      }
      if (isNew) {
        let roleId: string | undefined
        try {
          const created = await idempotency.run(JSON.stringify(input), (idempotencyKey) => create.mutateAsync({ ...input, idempotencyKey }))
          roleId = created.role?.id
        } catch {
          return
        }
        notify.success(t('roles.editor.created'))
        await refresh()
        await (roleId ? navigate({ to: '/admin/roles/$roleId', params: { roleId } }) : navigate({ to: '/admin/roles' }))
        return
      }
      try {
        await update.mutateAsync({ roleId: role.id, expectedVersion: meta.expectedVersion, ...input })
      } catch {
        return
      }
      notify.success(t('roles.editor.saved'))
      await refresh()
    },
  })

  const baseline = useEditBaseline(form, saved, role?.version ?? 0n)

  async function confirmRemove() {
    if (!role) return
    try {
      await remove.mutateAsync({ roleId: role.id, expectedVersion: role.version })
    } catch {
      return
    }
    deleting.close()
    await refresh()
    await navigate({ to: '/admin/roles' })
  }

  const extra = extraPermissionCodes(role?.permissionCodes ?? [], catalog.data?.permissions.map((p) => p.code))

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit({ expectedVersion: baseline.version })
      }}
    >
      {role && <RoleHeader role={role} onDelete={!role.system && can(P.rolesDelete) ? () => deleting.open(true) : undefined} />}
      <ChangedElsewhereAlert baseline={baseline} />
      {mutationError && <ErrorAlert error={mutationError} />}

      <Panel>
        <PanelHeader title={t('ui.roles.details')} />
        <PanelBody className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <form.Field name="name" validators={{ onBlur: ({ value }) => requiredError(value, t) }}>
            {(field) => (
              <FormField id="role-name" label={t('fields.name')} required={!readOnly} errors={field.state.meta.errors}>
                <Input
                  id="role-name"
                  readOnly={readOnly}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                  onBlur={field.handleBlur}
                />
              </FormField>
            )}
          </form.Field>
          <form.Field name="description">
            {(field) => (
              <FormField id="role-description" label={t('fields.description')}>
                <Textarea
                  id="role-description"
                  rows={2}
                  className="min-h-9"
                  readOnly={readOnly}
                  value={field.state.value}
                  onChange={(e) => field.handleChange(e.target.value)}
                />
              </FormField>
            )}
          </form.Field>
        </PanelBody>
      </Panel>

      <form.Field name="permissionCodes">
        {(field) => (
          <RolePermissionsPanel
            catalog={catalog}
            role={role}
            extra={extra}
            value={field.state.value}
            readOnly={readOnly}
            onChange={field.handleChange}
          />
        )}
      </form.Field>

      {!readOnly && (
        <div className="flex justify-end gap-2">
          <Link to="/admin/roles" className={buttonClasses('secondary')}>
            {t('common.cancel')}
          </Link>
          <form.Subscribe selector={(s) => s.isSubmitting}>
            {(isSubmitting) => (
              <Button type="submit" loading={isSubmitting} disabled={catalog.isPending && isNew}>
                {isNew ? t('roles.editor.create') : t('common.save')}
              </Button>
            )}
          </form.Subscribe>
        </div>
      )}

      {role && (
        <MutationConfirmDialog
          open={deleting.target !== null}
          onClose={deleting.close}
          mutation={remove}
          title={t('roles.editor.deleteTitle')}
          description={t('roles.editor.deleteBody', { name: role.name })}
          confirmLabel={t('common.delete')}
          destructive
          onConfirm={() => void confirmRemove()}
        />
      )}
    </form>
  )
}
