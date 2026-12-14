import type { PermissionCode } from '../../../core/identity/permissions'
import { P } from '../../../core/identity/permissions'

/**
 * UX-only: whether the editor shows a role read-only. System roles never
 * change; otherwise the caller needs the create or update permission. The
 * server enforces the same rules on every call.
 */
export function roleReadOnly(role: { system: boolean } | undefined, can: (code: PermissionCode) => boolean): boolean {
  if (role === undefined) return !can(P.rolesCreate)
  return role.system || !can(P.rolesUpdate)
}

/**
 * Codes on the role that the catalog does not list (retired codes, say), so
 * they stay visible and can be removed. Empty until the catalog has loaded.
 */
export function extraPermissionCodes(roleCodes: readonly string[], catalogCodes: readonly string[] | undefined): string[] {
  if (catalogCodes === undefined) return []
  const known = new Set(catalogCodes)
  return roleCodes.filter((code) => !known.has(code))
}
