import { type EffectivePermission, GrantSource, type Scope, ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import { type AppColumns, Badge, type BadgeTone, Code, createAppColumnHelper, DataTable, EmptyState } from '@vietstar/ui'
import { useMemo } from 'react'
import { scopeKindLabel, grantSourceLabel, userStatusLabel } from '../lib/labels'
import { Expiry } from './date-time'

const statusTone: Record<UserStatus, BadgeTone> = {
  [UserStatus.UNSPECIFIED]: 'neutral',
  [UserStatus.PENDING_ACTIVATION]: 'warning',
  [UserStatus.ACTIVE]: 'success',
  [UserStatus.DISABLED]: 'danger',
}

export function StatusBadge({ status }: { status: UserStatus }) {
  return (
    <Badge dot tone={statusTone[status] ?? 'neutral'}>
      {userStatusLabel(status)}
    </Badge>
  )
}

export function ScopeLabel({ scope }: { scope: Scope | undefined }) {
  const kind = scope?.kind ?? ScopeKind.UNSPECIFIED
  const target = [scope?.resourceType, scope?.resourceId].filter(Boolean).join(':')
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant="outline">{scopeKindLabel(kind)}</Badge>
      {target && <Code className="text-muted">{target}</Code>}
    </span>
  )
}

export function SourceBadge({ source, name }: { source: GrantSource; name?: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={source === GrantSource.ROLE ? 'primary' : 'info'}>{grantSourceLabel(source)}</Badge>
      {name && <span className="text-body-sm text-muted">{name}</span>}
    </span>
  )
}

const permissionHelper = createAppColumnHelper<EffectivePermission>()

function effectivePermissionId(p: EffectivePermission, index: number) {
  return `${p.code}|${p.source}|${p.sourceId}|${p.scope?.kind ?? 0}|${p.scope?.resourceId ?? ''}|${index}`
}

/** Effective permissions with their scope and the grant that conferred them. */
export function EffectivePermissionsTable({
  permissions,
  emptyText,
  label,
  className,
}: {
  permissions: readonly EffectivePermission[]
  emptyText: string
  label?: string
  /** Pass `rounded-none border-0` when the table fills a Panel. */
  className?: string
}) {
  const columns: AppColumns<EffectivePermission> = useMemo(
    () =>
      permissionHelper.columns([
        permissionHelper.accessor('code', {
          header: () => 'Quyền',
          cell: (info) => <Code>{info.getValue()}</Code>,
        }),
        permissionHelper.display({
          id: 'source',
          header: () => 'Nguồn',
          cell: (info) => <SourceBadge source={info.row.original.source} name={info.row.original.sourceName} />,
        }),
        permissionHelper.display({
          id: 'scope',
          header: () => 'Phạm vi',
          cell: (info) => <ScopeLabel scope={info.row.original.scope} />,
        }),
        permissionHelper.display({
          id: 'expiresAt',
          header: () => 'Hết hạn',
          cell: (info) => <Expiry value={info.row.original.expiresAt} />,
        }),
      ]),
    [],
  )
  return (
    <DataTable
      label={label ?? 'Quyền hiệu lực'}
      columns={columns}
      data={permissions}
      getRowId={effectivePermissionId}
      empty={<EmptyState title={emptyText} />}
      className={className}
    />
  )
}
