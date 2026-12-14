import { describe, expect, it } from 'vitest'
import { P, type PermissionCode } from '../../../core/identity/permissions'
import { extraPermissionCodes, roleReadOnly } from './role-access'

const holding =
  (...codes: PermissionCode[]) =>
  (code: PermissionCode) =>
    codes.includes(code)

describe('role access', () => {
  it('keeps system roles read-only even for full role managers', () => {
    expect(roleReadOnly({ system: true }, holding(P.rolesCreate, P.rolesUpdate, P.rolesDelete))).toBe(true)
  })

  it('needs create for a new role and update for an existing one', () => {
    expect(roleReadOnly(undefined, holding(P.rolesCreate))).toBe(false)
    expect(roleReadOnly(undefined, holding(P.rolesUpdate))).toBe(true)
    expect(roleReadOnly({ system: false }, holding(P.rolesUpdate))).toBe(false)
    expect(roleReadOnly({ system: false }, holding(P.rolesCreate))).toBe(true)
  })

  it('lists role codes the catalog no longer has, once the catalog loaded', () => {
    expect(extraPermissionCodes(['a.read', 'old.read'], ['a.read', 'b.read'])).toEqual(['old.read'])
    expect(extraPermissionCodes(['a.read', 'old.read'], undefined)).toEqual([])
  })
})
