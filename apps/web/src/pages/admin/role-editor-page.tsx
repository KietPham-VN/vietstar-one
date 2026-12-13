import type { JSX } from 'react'
import { Code as RpcCode } from '@connectrpc/connect'
import { useMutation, useQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import type { Permission } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { type Role, RoleService } from '@vietstar/api-client/identity/roles'
import {
  Alert,
  Badge,
  Button,
  buttonClasses,
  Checkbox,
  Code,
  ConfirmDialog,
  Input,
  notify,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from '@vietstar/ui'
import { ArrowLeft, Lock, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChangedElsewhereAlert } from '../../components/changed-elsewhere'
import { useEditBaseline } from '../../lib/edit-baseline'
import { useCan } from '../../auth/current-user-context'
import { ErrorAlert } from '../../components/error-alert'
import { FormField } from '../../components/form-field'
import { LoadingState, QueryState } from '../../components/states'
import { hasCode } from '../../lib/errors'
import { useIdempotencyKey } from '../../lib/idempotency'
import { invalidateServices } from '../../lib/invalidate'
import { actionLabel, buildMatrix, groupLabel } from '../../lib/permission-catalog'
import { P } from '../../lib/permissions'
import { requiredError } from '../../lib/validation'

function BackToRoles() {
  const { t } = useTranslation()
  return (
    <div className="mb-3">
      <Link to="/admin/roles" className="inline-flex items-center gap-1.5 text-label-md text-muted hover:text-foreground">
        <ArrowLeft aria-hidden className="size-3.5" />
        {t('roles.editor.backToList')}
      </Link>
    </div>
  )
}

export function RoleCreatePage(): JSX.Element {
  const { t } = useTranslation()
  return (
    <>
      <BackToRoles />
      <PageHeader title={t('roles.editor.createTitle')} description={t('roles.description')} />
      <RoleForm />
    </>
  )
}

export function RoleEditPage(): JSX.Element {
  const { t } = useTranslation()
  const { roleId } = useParams({ from: '/_app/admin/roles/$roleId' })
  const roleQuery = useQuery(RoleService.method.getRole, { roleId })
  const role = roleQuery.data?.role
  return (
    <>
      <BackToRoles />
      <QueryState query={roleQuery}>{role && <RoleForm key={role.id} role={role} />}</QueryState>
      {!role && roleQuery.isPending && <PageHeader title={t('roles.title')} />}
    </>
  )
}

/** Create (no `role`) or edit form: details plus the permission matrix over the server catalog. */
function RoleForm({ role }: { role?: Role }) {
  const { t } = useTranslation()
  const can = useCan()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const catalog = useQuery(PermissionService.method.listPermissions, {})
  const create = useMutation(RoleService.method.createRole)
  const update = useMutation(RoleService.method.updateRole)
  const remove = useMutation(RoleService.method.deleteRole)
  const idempotency = useIdempotencyKey()
  const [confirmDelete, setConfirmDelete] = useState(false)

  const isNew = role === undefined
  const readOnly = role?.system === true || (isNew ? !can(P.rolesCreate) : !can(P.rolesUpdate))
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
        const idempotencyKey = idempotency.keyFor(JSON.stringify(input))
        let roleId: string | undefined
        try {
          roleId = (await create.mutateAsync({ ...input, idempotencyKey })).role?.id
          idempotency.settle()
        } catch (error) {
          idempotency.settle(error)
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
    setConfirmDelete(false)
    await refresh()
    await navigate({ to: '/admin/roles' })
  }

  // Codes on the role that the catalog does not list (e.g. retired codes) stay visible.
  const catalogCodes = new Set(catalog.data?.permissions.map((p) => p.code) ?? [])
  const extraPermissions: Permission[] = (role?.permissionCodes ?? [])
    .filter((code) => catalog.data && !catalogCodes.has(code))
    .map((code) => ({ code, description: '' }) as Permission)

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit({ expectedVersion: baseline.version })
      }}
    >
      {role && (
        <PageHeader
          title={role.name}
          meta={
            role.system ? (
              <Badge tone="info">
                <Lock aria-hidden className="size-3" />
                {t('roles.systemBadge')}
              </Badge>
            ) : (
              <Badge>{t('ui.roles.custom')}</Badge>
            )
          }
          description={role.description || undefined}
          actions={
            !role.system &&
            can(P.rolesDelete) && (
              <Button
                variant="destructive-outline"
                onClick={() => {
                  remove.reset()
                  setConfirmDelete(true)
                }}
              >
                <Trash2 aria-hidden />
                {t('common.delete')}
              </Button>
            )
          }
        />
      )}
      {role?.system && (
        <Alert tone="info" title={t('roles.systemBadge')}>
          {t('roles.editor.systemReadOnly')}
        </Alert>
      )}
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
          <Panel>
            <PanelHeader
              title={t('ui.roles.matrix')}
              description={t('ui.roles.matrixDescription')}
              actions={
                catalog.data && (
                  <Badge tone="primary" className="tabular-nums">
                    {t('ui.roles.selected', {
                      count: field.state.value.length,
                      total: catalog.data.permissions.length + extraPermissions.length,
                    })}
                  </Badge>
                )
              }
            />
            {catalog.isPending && <LoadingState />}
            {catalog.isError && (
              <PanelBody className="space-y-3">
                {hasCode(catalog.error, RpcCode.PermissionDenied) ? (
                  <Alert tone="warning">{t('roles.editor.catalogDenied')}</Alert>
                ) : (
                  <ErrorAlert error={catalog.error} />
                )}
                {role && (
                  <div className="flex flex-wrap gap-1.5">
                    {role.permissionCodes.map((code) => (
                      <Badge key={code} variant="outline" className="font-mono">
                        {code}
                      </Badge>
                    ))}
                  </div>
                )}
              </PanelBody>
            )}
            {catalog.data && catalog.data.permissions.length === 0 && (
              <PanelBody>
                <p className="text-body-md text-muted">{t('roles.editor.noPermissions')}</p>
              </PanelBody>
            )}
            {catalog.data && catalog.data.permissions.length > 0 && (
              <PermissionMatrix
                permissions={catalog.data.permissions}
                extra={extraPermissions}
                value={field.state.value}
                readOnly={readOnly}
                onChange={field.handleChange}
              />
            )}
          </Panel>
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
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={t('roles.editor.deleteTitle')}
          description={t('roles.editor.deleteBody', { name: role.name })}
          confirmLabel={t('common.delete')}
          cancelLabel={t('common.cancel')}
          destructive
          pending={remove.isPending}
          onConfirm={() => void confirmRemove()}
        >
          {remove.error && <ErrorAlert error={remove.error} className="mt-3" />}
        </ConfirmDialog>
      )}
    </form>
  )
}

/**
 * Groups × actions grid derived from the catalog (`identity.users.read` →
 * row "identity.users", column "read"). Each checkbox is labelled with its
 * permission code; a cell without a code is not applicable.
 */
function PermissionMatrix({
  permissions,
  extra,
  value,
  readOnly,
  onChange,
}: {
  permissions: readonly Permission[]
  extra: readonly Permission[]
  value: readonly string[]
  readOnly: boolean
  onChange: (codes: string[]) => void
}) {
  const { t } = useTranslation()
  const matrix = buildMatrix(permissions.map((p) => p.code))
  const descriptions = new Map(permissions.map((p) => [p.code, p.description]))
  const selected = new Set(value)

  function toggle(codes: string[], on: boolean) {
    const next = new Set(value)
    for (const code of codes) {
      if (on) next.add(code)
      else next.delete(code)
    }
    onChange([...next])
  }

  return (
    <>
      <div className="overflow-x-auto">
        <Table aria-label={t('ui.roles.matrix')}>
          <TableHeader>
            <TableRow>
              <TableHead className="min-w-56">{t('ui.roles.group')}</TableHead>
              {matrix.actions.map((action) => (
                <TableHead key={action} className="text-center">
                  {actionLabel(action, t)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {matrix.groups.map((group) => {
              const codes = matrix.actions.map((a) => matrix.cells.get(`${group}|${a}`)).filter((c): c is string => Boolean(c))
              const held = codes.filter((c) => selected.has(c)).length
              const label = groupLabel(group, t)
              return (
                <TableRow key={group}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Checkbox
                        aria-label={t('ui.roles.toggleGroup', { group: label })}
                        checked={held === 0 ? false : held === codes.length ? true : 'indeterminate'}
                        disabled={readOnly}
                        onCheckedChange={() => toggle(codes, held !== codes.length)}
                      />
                      <div className="min-w-0">
                        <p className="text-label-lg text-foreground">{label}</p>
                        <Code className="text-muted">{group}</Code>
                      </div>
                    </div>
                  </TableCell>
                  {matrix.actions.map((action) => {
                    const code = matrix.cells.get(`${group}|${action}`)
                    return (
                      <TableCell key={action} className="text-center">
                        {code ? (
                          <Checkbox
                            aria-label={code}
                            title={descriptions.get(code) ? `${code} — ${descriptions.get(code)}` : code}
                            checked={selected.has(code)}
                            disabled={readOnly}
                            onCheckedChange={(checked) => toggle([code], checked === true)}
                          />
                        ) : (
                          <span aria-hidden className="text-faint">
                            —
                          </span>
                        )}
                      </TableCell>
                    )
                  })}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      {extra.length > 0 && (
        <div className="space-y-2 border-t border-border px-4 py-3">
          <p className="text-label-sm text-muted uppercase">{t('ui.roles.otherCodes')}</p>
          <ul className="flex flex-wrap gap-4">
            {extra.map((permission) => (
              <li key={permission.code} className="flex items-center gap-2">
                <Checkbox
                  id={`perm-${permission.code}`}
                  checked={selected.has(permission.code)}
                  disabled={readOnly}
                  onCheckedChange={(checked) => toggle([permission.code], checked === true)}
                />
                <label htmlFor={`perm-${permission.code}`}>
                  <Code>{permission.code}</Code>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
