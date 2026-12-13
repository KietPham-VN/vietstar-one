import { Code as RpcCode } from '@connectrpc/connect'
import type { UseQueryResult } from '@tanstack/react-query'
import type { ListPermissionsResponse } from '@vietstar/api-client/identity/permissions'
import type { Role } from '@vietstar/api-client/identity/roles'
import { Alert, Badge, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../../../components/error-alert'
import { LoadingState } from '../../../components/states'
import { hasCode } from '../../../lib/errors'
import { PermissionMatrix } from './permission-matrix'

/**
 * The role's permission codes over the server catalog: loading, a denied or
 * failed catalog (the role's codes stay listed), an empty catalog, or the matrix.
 */
export function RolePermissionsPanel({
  catalog,
  role,
  extra,
  value,
  readOnly,
  onChange,
}: {
  catalog: UseQueryResult<ListPermissionsResponse>
  role: Role | undefined
  extra: readonly string[]
  value: readonly string[]
  readOnly: boolean
  onChange: (codes: string[]) => void
}) {
  const { t } = useTranslation()
  return (
    <Panel>
      <PanelHeader
        title={t('ui.roles.matrix')}
        description={t('ui.roles.matrixDescription')}
        actions={
          catalog.data && (
            <Badge tone="primary" className="tabular-nums">
              {t('ui.roles.selected', {
                count: value.length,
                total: catalog.data.permissions.length + extra.length,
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
        <PermissionMatrix permissions={catalog.data.permissions} extra={extra} value={value} readOnly={readOnly} onChange={onChange} />
      )}
    </Panel>
  )
}
