import type { JSX } from 'react'
import { useMutation, useQuery } from '@connectrpc/connect-query'
import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { type EffectivePermission, ScopeKind, type User, UserStatus } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { type PermissionGrant, PermissionService } from '@vietstar/api-client/identity/permissions'
import { type RoleAssignment, RoleService } from '@vietstar/api-client/identity/roles'
import { SessionService } from '@vietstar/api-client/identity/sessions'
import { UserService } from '@vietstar/api-client/identity/users'
import {
  Alert,
  type AppColumns,
  Avatar,
  Badge,
  Button,
  Code,
  ConfirmDialog,
  createAppColumnHelper,
  DataTable,
  DescriptionList,
  EmptyState,
  Input,
  Label,
  NativeSelect,
  notify,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  SearchInput,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@vietstar/ui'
import { ArrowLeft, CircleCheck, CircleSlash, KeyRound, LogOut, ShieldCheck, UserRound, UserX } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChangedElsewhereAlert } from '../../components/changed-elsewhere'
import { useEditBaseline } from '../../lib/edit-baseline'
import { useCan } from '../../auth/current-user-context'
import { ErrorAlert } from '../../components/error-alert'
import { FormField } from '../../components/form-field'
import { DateTime, EffectivePermissionsTable, Expiry, ScopeLabel, SourceBadge, StatusBadge } from '../../components/identity-labels'
import { ScopeFields } from '../../components/scope-fields'
import { QueryState } from '../../components/states'
import { timestampFromLocalInput } from '../../lib/format'
import { invalidateServices } from '../../lib/invalidate'
import { P } from '../../lib/permissions'
import { GLOBAL_SCOPE, type ScopeValue, toScopeInit } from '../../lib/scope'
import { emailError, requiredError } from '../../lib/validation'

export type UserDetailTab = 'profile' | 'access' | 'effective'

export function UserDetailPage(): JSX.Element {
  const { t } = useTranslation()
  const { userId } = useParams({ from: '/_app/admin/users/$userId' })
  const { created, tab = 'profile' } = useSearch({ from: '/_app/admin/users/$userId' })
  const navigate = useNavigate()
  const userQuery = useQuery(UserService.method.getUser, { userId })
  const user = userQuery.data?.user

  return (
    <>
      <QueryState query={userQuery}>
        {user && (
          <>
            <UserHeader user={user} />
            {created && (
              <Alert tone="success" className="mb-4">
                {t('users.create.success', { username: user.username })}
              </Alert>
            )}
            <Tabs
              value={tab}
              onValueChange={(value) =>
                void navigate({
                  to: '/admin/users/$userId',
                  params: { userId },
                  search: { tab: value === 'profile' ? undefined : (value as UserDetailTab) },
                  replace: true,
                })
              }
            >
              <TabsList>
                <TabsTrigger value="profile">
                  <UserRound aria-hidden />
                  {t('ui.userDetail.tabProfile')}
                </TabsTrigger>
                <TabsTrigger value="access">
                  <KeyRound aria-hidden />
                  {t('ui.userDetail.tabAccess')}
                </TabsTrigger>
                <TabsTrigger value="effective">
                  <ShieldCheck aria-hidden />
                  {t('ui.userDetail.tabEffective')}
                </TabsTrigger>
              </TabsList>
              {/* Kept mounted so unsaved profile edits survive switching tabs. */}
              <TabsContent value="profile" forceMount className="data-[state=inactive]:hidden">
                <ProfileTab user={user} />
              </TabsContent>
              <TabsContent value="access" className="space-y-4">
                <RoleAssignmentsPanel userId={user.id} />
                <DirectGrantsPanel userId={user.id} />
              </TabsContent>
              <TabsContent value="effective">
                <EffectiveTab userId={user.id} />
              </TabsContent>
            </Tabs>
          </>
        )}
      </QueryState>
    </>
  )
}

/** Refreshes everything that a change to a user's access can affect. */
function useRefreshAccess() {
  const queryClient = useQueryClient()
  return () => invalidateServices(queryClient, UserService, RoleService, PermissionService, AuthService)
}

function UserHeader({ user }: { user: User }) {
  const { t } = useTranslation()
  const can = useCan()
  const refresh = useRefreshAccess()
  const [confirm, setConfirm] = useState<'status' | 'sessions' | null>(null)
  const disable = useMutation(UserService.method.disableUser)
  const enable = useMutation(UserService.method.enableUser)
  const revokeSessions = useMutation(SessionService.method.revokeUserSessions)
  const isDisabled = user.status === UserStatus.DISABLED
  const statusMutation = isDisabled ? enable : disable
  const name = user.displayName || user.username

  async function confirmStatus() {
    try {
      await statusMutation.mutateAsync({ userId: user.id, expectedVersion: user.version })
    } catch {
      return
    }
    setConfirm(null)
    await refresh()
  }

  async function confirmRevokeSessions() {
    let count: bigint
    try {
      count = (await revokeSessions.mutateAsync({ userId: user.id })).revokedSessions
    } catch {
      return
    }
    setConfirm(null)
    notify.success(t('users.detail.revokedSessions', { count: Number(count) }))
  }

  return (
    <>
      <div className="mb-3">
        <Link to="/admin/users" className="inline-flex items-center gap-1.5 text-label-md text-muted hover:text-foreground">
          <ArrowLeft aria-hidden className="size-3.5" />
          {t('users.detail.backToList')}
        </Link>
      </div>
      <PageHeader
        leading={<Avatar name={name} className="size-11 text-label-lg" />}
        title={name}
        meta={
          <>
            <Badge variant="outline" className="font-mono">
              {user.username}
            </Badge>
            <StatusBadge status={user.status} />
          </>
        }
        description={user.email}
        actions={
          <>
            {can(P.sessionsRevoke) && (
              <Button
                variant="secondary"
                onClick={() => {
                  revokeSessions.reset()
                  setConfirm('sessions')
                }}
              >
                <LogOut aria-hidden />
                {t('users.detail.revokeSessions')}
              </Button>
            )}
            {can(P.usersDisable) && (
              <Button
                variant={isDisabled ? 'secondary' : 'destructive-outline'}
                onClick={() => {
                  statusMutation.reset()
                  setConfirm('status')
                }}
              >
                {isDisabled ? <UserRound aria-hidden /> : <UserX aria-hidden />}
                {isDisabled ? t('users.detail.enable') : t('users.detail.disable')}
              </Button>
            )}
          </>
        }
      />
      <ConfirmDialog
        open={confirm === 'status'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={isDisabled ? t('users.detail.enableTitle') : t('users.detail.disableTitle')}
        description={
          isDisabled
            ? t('users.detail.enableBody', { username: user.username })
            : t('users.detail.disableBody', { username: user.username })
        }
        confirmLabel={isDisabled ? t('users.detail.enable') : t('users.detail.disable')}
        cancelLabel={t('common.cancel')}
        destructive={!isDisabled}
        pending={statusMutation.isPending}
        onConfirm={() => void confirmStatus()}
      >
        {statusMutation.error && <ErrorAlert error={statusMutation.error} className="mt-3" />}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'sessions'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t('users.detail.revokeSessionsTitle')}
        description={t('users.detail.revokeSessionsBody', { username: user.username })}
        confirmLabel={t('sessions.revoke')}
        cancelLabel={t('common.cancel')}
        destructive
        pending={revokeSessions.isPending}
        onConfirm={() => void confirmRevokeSessions()}
      >
        {revokeSessions.error && <ErrorAlert error={revokeSessions.error} className="mt-3" />}
      </ConfirmDialog>
    </>
  )
}

function ProfileTab({ user }: { user: User }) {
  const { t } = useTranslation()
  const can = useCan()
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Panel>
        <PanelHeader title={t('users.detail.profile')} />
        <UserEditForm key={user.id} user={user} readOnly={!can(P.usersUpdate)} />
      </Panel>
      <Panel>
        <PanelHeader title={t('ui.users.accountInfo')} />
        <PanelBody>
          <DescriptionList
            className="sm:grid-cols-1 lg:grid-cols-1"
            items={[
              { term: t('ui.users.id'), detail: <Code className="break-all whitespace-normal">{user.id}</Code> },
              { term: t('fields.username'), detail: <Code>{user.username}</Code> },
              { term: t('fields.createdAt'), detail: <DateTime value={user.createdAt} /> },
              { term: t('fields.updatedAt'), detail: <DateTime value={user.updatedAt} /> },
              { term: t('fields.version'), detail: <Code>{user.version.toString()}</Code> },
            ]}
          />
        </PanelBody>
      </Panel>
    </div>
  )
}

function UserEditForm({ user, readOnly }: { user: User; readOnly: boolean }) {
  const { t } = useTranslation()
  const refresh = useRefreshAccess()
  const update = useMutation(UserService.method.updateUser)

  const saved = { email: user.email, displayName: user.displayName }
  const form = useForm({
    defaultValues: saved,
    onSubmitMeta: { expectedVersion: 0n },
    onSubmit: async ({ value, meta }) => {
      try {
        // Optimistic concurrency: the server rejects the update with Aborted if
        // the user changed since these edits began (see useEditBaseline).
        await update.mutateAsync({
          userId: user.id,
          expectedVersion: meta.expectedVersion,
          email: value.email.trim().toLowerCase(),
          displayName: value.displayName.trim(),
        })
      } catch {
        return
      }
      notify.success(t('users.detail.saved'))
      await refresh()
    },
  })

  const baseline = useEditBaseline(form, saved, user.version)

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit({ expectedVersion: baseline.version })
      }}
    >
      <PanelBody className="grid gap-4 sm:grid-cols-2">
        {baseline.changedElsewhere && <ChangedElsewhereAlert baseline={baseline} className="sm:col-span-2" />}
        {update.error && (
          <div className="sm:col-span-2">
            <ErrorAlert error={update.error} />
          </div>
        )}
        <form.Field name="displayName" validators={{ onBlur: ({ value }) => requiredError(value, t) }}>
          {(field) => (
            <FormField id="edit-display-name" label={t('fields.displayName')} required={!readOnly} errors={field.state.meta.errors}>
              <Input
                id="edit-display-name"
                readOnly={readOnly}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                onBlur={field.handleBlur}
              />
            </FormField>
          )}
        </form.Field>
        <form.Field name="email" validators={{ onBlur: ({ value }) => emailError(value, t) }}>
          {(field) => (
            <FormField id="edit-email" label={t('fields.email')} required={!readOnly} errors={field.state.meta.errors}>
              <Input
                id="edit-email"
                type="email"
                readOnly={readOnly}
                value={field.state.value}
                onChange={(e) => field.handleChange(e.target.value)}
                onBlur={field.handleBlur}
              />
            </FormField>
          )}
        </form.Field>
      </PanelBody>
      {!readOnly && (
        <div className="flex justify-end border-t border-border px-4 py-3">
          <form.Subscribe selector={(s) => [s.isSubmitting, s.isDirty] as const}>
            {([isSubmitting, isDirty]) => (
              <Button type="submit" loading={isSubmitting} disabled={!isDirty}>
                {t('common.save')}
              </Button>
            )}
          </form.Subscribe>
        </div>
      )}
    </form>
  )
}

const assignmentHelper = createAppColumnHelper<RoleAssignment>()
const NO_ASSIGNMENTS: RoleAssignment[] = []

function RoleAssignmentsPanel({ userId }: { userId: string }) {
  const { t } = useTranslation()
  const can = useCan()
  const canAssign = can(P.rolesAssign)
  const refresh = useRefreshAccess()
  const assignments = useQuery(RoleService.method.listRoleAssignments, { userId })
  const remove = useMutation(RoleService.method.removeRoleAssignment)
  const resetRemove = remove.reset
  const [pendingRemove, setPendingRemove] = useState<RoleAssignment | null>(null)

  async function confirmRemove() {
    if (!pendingRemove) return
    try {
      await remove.mutateAsync({ assignmentId: pendingRemove.id })
    } catch {
      return
    }
    setPendingRemove(null)
    await refresh()
  }

  const columns: AppColumns<RoleAssignment> = useMemo(
    () =>
      assignmentHelper.columns([
        assignmentHelper.accessor('roleName', {
          header: () => t('fields.role'),
          cell: (info) => (
            <Link
              to="/admin/roles/$roleId"
              params={{ roleId: info.row.original.roleId }}
              className="text-label-lg text-foreground hover:text-primary hover:underline"
            >
              {info.getValue() || info.row.original.roleId}
            </Link>
          ),
        }),
        assignmentHelper.display({ id: 'scope', header: () => t('scope.label'), cell: (info) => <ScopeLabel scope={info.row.original.scope} /> }),
        assignmentHelper.display({ id: 'granted', header: () => t('fields.grantedAt'), cell: (info) => <DateTime value={info.row.original.grantedAt} /> }),
        assignmentHelper.display({ id: 'expires', header: () => t('fields.expiresAt'), cell: (info) => <Expiry value={info.row.original.expiresAt} /> }),
        ...(canAssign
          ? [
              assignmentHelper.display({
                id: 'actions',
                header: () => <span className="sr-only">{t('common.actions')}</span>,
                meta: { className: 'text-right' },
                cell: (info) => (
                  <Button
                    variant="destructive-outline"
                    size="sm"
                    onClick={() => {
                      resetRemove()
                      setPendingRemove(info.row.original)
                    }}
                  >
                    {t('users.assignments.remove')}
                  </Button>
                ),
              }),
            ]
          : []),
      ]),
    [t, canAssign, resetRemove],
  )

  return (
    <Panel>
      <PanelHeader title={t('users.assignments.title')} />
      <QueryState query={assignments} compact skeleton={{ columns: 4, rows: 2 }}>
        <DataTable
          label={t('users.assignments.title')}
          columns={columns}
          data={assignments.data?.assignments ?? NO_ASSIGNMENTS}
          getRowId={(row) => row.id}
          empty={<EmptyState title={t('users.assignments.empty')} />}
          className="rounded-none border-0"
        />
      </QueryState>
      {canAssign && (
        <div className="border-t border-border bg-surface-subtle/50">
          <AssignRoleForm userId={userId} onAssigned={refresh} />
        </div>
      )}
      <ConfirmDialog
        open={pendingRemove !== null}
        onOpenChange={(open) => !open && setPendingRemove(null)}
        title={t('users.assignments.removeTitle')}
        description={t('users.assignments.removeBody', { role: pendingRemove?.roleName ?? '' })}
        confirmLabel={t('users.assignments.remove')}
        cancelLabel={t('common.cancel')}
        destructive
        pending={remove.isPending}
        onConfirm={() => void confirmRemove()}
      >
        {remove.error && <ErrorAlert error={remove.error} className="mt-3" />}
      </ConfirmDialog>
    </Panel>
  )
}

function ExpiresField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {t('fields.expiresAt')} <span className="text-muted">({t('common.optional')})</span>
      </Label>
      <Input id={id} type="datetime-local" className="tabular-nums" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

function AssignRoleForm({ userId, onAssigned }: { userId: string; onAssigned: () => Promise<void> }) {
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

const grantHelper = createAppColumnHelper<PermissionGrant>()
const NO_GRANTS: PermissionGrant[] = []

function DirectGrantsPanel({ userId }: { userId: string }) {
  const { t } = useTranslation()
  const can = useCan()
  const canRevoke = can(P.permissionsRevoke)
  const refresh = useRefreshAccess()
  const grants = useQuery(PermissionService.method.listPermissionGrants, { userId })
  const revoke = useMutation(PermissionService.method.revokePermission)
  const resetRevoke = revoke.reset
  const [pendingRevoke, setPendingRevoke] = useState<PermissionGrant | null>(null)

  async function confirmRevoke() {
    if (!pendingRevoke) return
    try {
      await revoke.mutateAsync({ grantId: pendingRevoke.id })
    } catch {
      return
    }
    setPendingRevoke(null)
    await refresh()
  }

  const columns: AppColumns<PermissionGrant> = useMemo(
    () =>
      grantHelper.columns([
        grantHelper.accessor('code', { header: () => t('fields.permission'), cell: (info) => <Code>{info.getValue()}</Code> }),
        grantHelper.display({ id: 'scope', header: () => t('scope.label'), cell: (info) => <ScopeLabel scope={info.row.original.scope} /> }),
        grantHelper.display({ id: 'granted', header: () => t('fields.grantedAt'), cell: (info) => <DateTime value={info.row.original.grantedAt} /> }),
        grantHelper.display({ id: 'expires', header: () => t('fields.expiresAt'), cell: (info) => <Expiry value={info.row.original.expiresAt} /> }),
        ...(canRevoke
          ? [
              grantHelper.display({
                id: 'actions',
                header: () => <span className="sr-only">{t('common.actions')}</span>,
                meta: { className: 'text-right' },
                cell: (info) => (
                  <Button
                    variant="destructive-outline"
                    size="sm"
                    onClick={() => {
                      resetRevoke()
                      setPendingRevoke(info.row.original)
                    }}
                  >
                    {t('users.grants.revoke')}
                  </Button>
                ),
              }),
            ]
          : []),
      ]),
    [t, canRevoke, resetRevoke],
  )

  return (
    <Panel>
      <PanelHeader title={t('users.grants.title')} />
      <QueryState query={grants} compact skeleton={{ columns: 4, rows: 2 }}>
        <DataTable
          label={t('users.grants.title')}
          columns={columns}
          data={grants.data?.grants ?? NO_GRANTS}
          getRowId={(row) => row.id}
          empty={<EmptyState title={t('users.grants.empty')} />}
          className="rounded-none border-0"
        />
      </QueryState>
      {can(P.permissionsGrant) && (
        <div className="border-t border-border bg-surface-subtle/50">
          <GrantPermissionForm userId={userId} onGranted={refresh} />
        </div>
      )}
      <ConfirmDialog
        open={pendingRevoke !== null}
        onOpenChange={(open) => !open && setPendingRevoke(null)}
        title={t('users.grants.revokeTitle')}
        description={t('users.grants.revokeBody', { code: pendingRevoke?.code ?? '' })}
        confirmLabel={t('users.grants.revoke')}
        cancelLabel={t('common.cancel')}
        destructive
        pending={revoke.isPending}
        onConfirm={() => void confirmRevoke()}
      >
        {revoke.error && <ErrorAlert error={revoke.error} className="mt-3" />}
      </ConfirmDialog>
    </Panel>
  )
}

function GrantPermissionForm({ userId, onGranted }: { userId: string; onGranted: () => Promise<void> }) {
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

const NO_EFFECTIVE: EffectivePermission[] = []

/** PBAC inspection: the server's effective permission set plus a single-permission check. */
function EffectiveTab({ userId }: { userId: string }) {
  const { t } = useTranslation()
  const effective = useQuery(PermissionService.method.getEffectivePermissions, { userId })
  const [filter, setFilter] = useState('')
  const permissions = effective.data?.permissions ?? NO_EFFECTIVE
  const needle = filter.trim().toLowerCase()
  const filtered = needle ? permissions.filter((p) => p.code.toLowerCase().includes(needle)) : permissions

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[1fr_360px]">
      <Panel>
        <PanelHeader
          title={t('users.effective.title')}
          description={t('users.effective.description')}
          actions={
            <SearchInput
              id="effective-filter"
              label={t('ui.userDetail.filterLabel')}
              className="w-64 min-w-0 flex-none"
              inputClassName="h-8 font-mono"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          }
        />
        <QueryState query={effective} compact skeleton={{ columns: 4 }}>
          <EffectivePermissionsTable
            label={t('users.effective.title')}
            permissions={filtered}
            emptyText={needle ? t('ui.userDetail.noMatch') : t('users.effective.empty')}
            className="rounded-none border-0"
          />
        </QueryState>
      </Panel>
      {effective.data && <PermissionInspector permissions={permissions} />}
    </div>
  )
}

function PermissionInspector({ permissions }: { permissions: readonly EffectivePermission[] }) {
  const { t } = useTranslation()
  const catalog = useQuery(PermissionService.method.listPermissions, {})
  const [code, setCode] = useState('')
  // Without catalog access, offer the codes the user already holds.
  const codes = catalog.data
    ? catalog.data.permissions.map((p) => p.code)
    : [...new Set(permissions.map((p) => p.code))].sort()
  const matches = permissions.filter((p) => p.code === code)
  const allowed = matches.some((p) => p.scope?.kind === ScopeKind.GLOBAL)

  return (
    <Panel>
      <PanelHeader title={t('ui.userDetail.inspectorTitle')} description={t('ui.userDetail.inspectorNote')} />
      <PanelBody className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="inspect-code">{t('ui.userDetail.inspectorLabel')}</Label>
          <NativeSelect id="inspect-code" className="font-mono" value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">{t('ui.userDetail.inspectorPlaceholder')}</option>
            {codes.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </NativeSelect>
        </div>
        {code && (
          <div aria-live="polite" className="space-y-3 rounded-sm border border-border p-3">
            <div className="flex items-center justify-between gap-2">
              <Code>{code}</Code>
              {allowed ? (
                <Badge tone="success">
                  <CircleCheck aria-hidden className="size-3.5" />
                  {t('ui.userDetail.allowed')}
                </Badge>
              ) : (
                <Badge tone="danger">
                  <CircleSlash aria-hidden className="size-3.5" />
                  {t('ui.userDetail.notGranted')}
                </Badge>
              )}
            </div>
            {matches.length > 0 && (
              <div className="space-y-2">
                <p className="text-label-sm text-muted uppercase">{t('ui.userDetail.allowedVia')}</p>
                <ul className="space-y-2">
                  {matches.map((p, index) => (
                    <li
                      key={`${p.sourceId}|${index}`}
                      className="flex flex-wrap items-center gap-2 text-body-sm"
                    >
                      <SourceBadge source={p.source} name={p.sourceName} />
                      <ScopeLabel scope={p.scope} />
                      <span className="text-muted">
                        {t('fields.expiresAt')}: <Expiry value={p.expiresAt} />
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </PanelBody>
    </Panel>
  )
}

