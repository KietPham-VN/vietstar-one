import type { Permission } from '@vietstar/api-client/identity'
import { Checkbox, Code, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { actionLabel, buildMatrix, groupLabel, groupRows, toggleCodes } from './permission-catalog'

/**
 * Groups × actions grid derived from the catalog (`identity.users.read` →
 * row "identity.users", column "read"). Each checkbox is labelled with its
 * permission code; a cell without a code is not applicable.
 */
export function PermissionMatrix({
  permissions,
  extra,
  value,
  readOnly,
  onChange,
}: {
  permissions: readonly Permission[]
  /** Codes on the role that the catalog does not list. */
  extra: readonly string[]
  value: readonly string[]
  readOnly: boolean
  onChange: (codes: string[]) => void
}) {
  const { t } = useTranslation()
  const matrix = buildMatrix(permissions.map((p) => p.code))
  const descriptions = new Map(permissions.map((p) => [p.code, p.description]))
  const selected = new Set(value)

  const toggle = (codes: readonly string[], on: boolean) => onChange(toggleCodes(value, codes, on))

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
            {groupRows(matrix, selected).map(({ group, codes, state }) => {
              const label = groupLabel(group, t)
              return (
                <TableRow key={group}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Checkbox
                        aria-label={t('ui.roles.toggleGroup', { group: label })}
                        checked={state}
                        disabled={readOnly}
                        onCheckedChange={() => toggle(codes, state !== true)}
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
            {extra.map((code) => (
              <li key={code} className="flex items-center gap-2">
                <Checkbox
                  id={`perm-${code}`}
                  checked={selected.has(code)}
                  disabled={readOnly}
                  onCheckedChange={(checked) => toggle([code], checked === true)}
                />
                <label htmlFor={`perm-${code}`}>
                  <Code>{code}</Code>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
