import type { Permission } from '@vietstar/api-client/identity'
import { Checkbox, Code, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@vietstar/ui'
import { useTranslation } from 'react-i18next'
import { actionLabel, buildMatrix, groupLabel } from './permission-catalog'

export function PermissionMatrix({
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
