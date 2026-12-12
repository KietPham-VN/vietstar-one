import { ScopeKind } from '@vietstar/api-client/identity'
import { Input, Label, NativeSelect } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { scopeKindKey } from '../lib/labels'
import type { ScopeValue } from '../lib/scope'

const SCOPE_KINDS = [ScopeKind.GLOBAL, ScopeKind.BRANCH, ScopeKind.WAREHOUSE, ScopeKind.RESOURCE] as const

/** Scope selector; defaults to global and warns that other kinds are rejected for now. */
export function ScopeFields({ idPrefix, value, onChange }: { idPrefix: string; value: ScopeValue; onChange: (value: ScopeValue) => void }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-scope-kind`}>{t('scope.label')}</Label>
        <NativeSelect
          id={`${idPrefix}-scope-kind`}
          value={String(value.kind)}
          onChange={(e) => onChange({ ...value, kind: Number(e.target.value) as ScopeKind })}
        >
          {SCOPE_KINDS.map((kind) => (
            <option key={kind} value={String(kind)}>
              {t(scopeKindKey(kind))}
            </option>
          ))}
        </NativeSelect>
      </div>
      {value.kind !== ScopeKind.GLOBAL && (
        <>
          <p className="text-body-sm text-on-warning-container">{t('scope.nonGlobalNote')}</p>
          {value.kind === ScopeKind.RESOURCE && (
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-scope-type`}>{t('scope.resourceType')}</Label>
              <Input
                id={`${idPrefix}-scope-type`}
                className="font-mono"
                value={value.resourceType}
                placeholder="repair.work_order"
                onChange={(e) => onChange({ ...value, resourceType: e.target.value })}
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-scope-id`}>{t('scope.resourceId')}</Label>
            <Input
              id={`${idPrefix}-scope-id`}
              className="font-mono"
              value={value.resourceId}
              onChange={(e) => onChange({ ...value, resourceId: e.target.value })}
            />
          </div>
        </>
      )}
    </div>
  )
}
