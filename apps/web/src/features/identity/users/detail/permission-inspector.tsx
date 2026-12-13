import { useQuery } from '@connectrpc/connect-query'
import { type EffectivePermission, ScopeKind } from '@vietstar/api-client/identity'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { Badge, Code, Label, NativeSelect, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { CircleCheck, CircleSlash } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Expiry } from '../../../../components/date-time'
import { ScopeLabel, SourceBadge } from '../../../../components/identity-labels'

export function PermissionInspector({ permissions }: { permissions: readonly EffectivePermission[] }) {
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
