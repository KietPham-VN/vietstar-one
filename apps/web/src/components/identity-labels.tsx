import type { Timestamp } from '@bufbuild/protobuf/wkt'
import { type EffectivePermission, GrantSource, type Scope, ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import { type AppColumns, Badge, type BadgeTone, Code, createAppColumnHelper, DataTable, EmptyState } from '@vietstar/ui'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { formatTimestamp } from '../lib/format'
import { scopeKindKey, sourceKey, statusKey } from '../lib/labels'

const statusTone: Record<UserStatus, BadgeTone> = {
  [UserStatus.UNSPECIFIED]: 'neutral',
  [UserStatus.PENDING_ACTIVATION]: 'warning',
  [UserStatus.ACTIVE]: 'success',
  [UserStatus.DISABLED]: 'danger',
}

export function StatusBadge({ status }: { status: UserStatus }) {
  const { t } = useTranslation()
  return (
    <Badge dot tone={statusTone[status] ?? 'neutral'}>
      {t(statusKey(status))}
    </Badge>
  )
}

export function ScopeLabel({ scope }: { scope: Scope | undefined }) {
  const { t } = useTranslation()
  const kind = scope?.kind ?? ScopeKind.UNSPECIFIED
  const target = [scope?.resourceType, scope?.resourceId].filter(Boolean).join(':')
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant="outline">{t(scopeKindKey(kind))}</Badge>
      {target && <Code className="text-muted">{target}</Code>}
    </span>
  )
}

export function SourceBadge({ source, name }: { source: GrantSource; name?: string }) {
  const { t } = useTranslation()
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={source === GrantSource.ROLE ? 'primary' : 'info'}>{t(sourceKey(source))}</Badge>
      {name && <span className="text-body-sm text-muted">{name}</span>}
    </span>
  )
}

export function DateTime({ value }: { value: Timestamp | undefined }) {
  const { i18n } = useTranslation()
  return <span className="whitespace-nowrap tabular-nums">{formatTimestamp(value, i18n.language)}</span>
}

export function Expiry({ value }: { value: Timestamp | undefined }) {
  const { t } = useTranslation()
  return value ? <DateTime value={value} /> : <span className="text-muted">{t('common.never')}</span>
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
  const { t } = useTranslation()
  const columns: AppColumns<EffectivePermission> = useMemo(
    () =>
      permissionHelper.columns([
        permissionHelper.accessor('code', {
          header: () => t('fields.permission'),
          cell: (info) => <Code>{info.getValue()}</Code>,
        }),
        permissionHelper.display({
          id: 'source',
          header: () => t('fields.source'),
          cell: (info) => <SourceBadge source={info.row.original.source} name={info.row.original.sourceName} />,
        }),
        permissionHelper.display({
          id: 'scope',
          header: () => t('scope.label'),
          cell: (info) => <ScopeLabel scope={info.row.original.scope} />,
        }),
        permissionHelper.display({
          id: 'expiresAt',
          header: () => t('fields.expiresAt'),
          cell: (info) => <Expiry value={info.row.original.expiresAt} />,
        }),
      ]),
    [t],
  )
  return (
    <DataTable
      label={label ?? t('profile.effectivePermissions')}
      columns={columns}
      data={permissions}
      getRowId={effectivePermissionId}
      empty={<EmptyState title={emptyText} />}
      className={className}
    />
  )
}
