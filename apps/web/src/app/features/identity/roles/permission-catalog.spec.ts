import { describe, expect, it } from 'vitest'
import { P } from '../../../core/identity/permissions'
import { actionLabel, actionName, buildMatrix, groupLabel, groupName, groupRows, parseCode, toggleCodes } from './permission-catalog'

const CODES = ['identity.users.read', 'identity.users.create', 'identity.roles.read', 'catalog.products.publish', 'standalone']

describe('permission catalog', () => {
  it('splits codes at the last dot', () => {
    expect(parseCode('identity.users.read')).toEqual({ code: 'identity.users.read', group: 'identity.users', action: 'read' })
    expect(parseCode('standalone')).toEqual({ code: 'standalone', group: 'standalone', action: 'standalone' })
  })

  it('builds rows and columns in catalog order', () => {
    const matrix = buildMatrix(CODES)
    expect(matrix.groups).toEqual(['identity.users', 'identity.roles', 'catalog.products', 'standalone'])
    expect(matrix.actions).toEqual(['read', 'create', 'publish', 'standalone'])
    expect(matrix.cells.get('identity.roles|read')).toBe('identity.roles.read')
    expect(matrix.cells.has('identity.roles|create')).toBe(false)
  })

  it('reports each group as all, none or some of its codes', () => {
    const rows = groupRows(buildMatrix(CODES), new Set(['identity.users.read', 'identity.roles.read']))
    expect(rows.map((r) => [r.group, r.codes, r.state])).toEqual([
      ['identity.users', ['identity.users.read', 'identity.users.create'], 'indeterminate'],
      ['identity.roles', ['identity.roles.read'], true],
      ['catalog.products', ['catalog.products.publish'], false],
      ['standalone', ['standalone'], false],
    ])
  })

  it('lists the actions outside read, create, update and delete separately', () => {
    const rows = groupRows(buildMatrix([...CODES, 'identity.users.update', 'identity.users.delete', 'identity.users.disable']), new Set())
    expect(rows.map((r) => r.others)).toEqual([
      [{ action: 'disable', code: 'identity.users.disable' }],
      [],
      [{ action: 'publish', code: 'catalog.products.publish' }],
      [{ action: 'standalone', code: 'standalone' }],
    ])
    expect(rows.map((r) => r.codes.length)).toEqual([5, 1, 1, 1])
  })

  it('lists every action of a group in the order of the columns and names its checkboxes', () => {
    const codes = ['identity.users.disable', 'identity.users.update', 'identity.users.read']
    const [users] = groupRows(buildMatrix(codes), new Set(['identity.users.read']))
    expect(users?.actions.map((a) => a.code)).toEqual(['identity.users.read', 'identity.users.update', 'identity.users.disable'])
    expect(users && groupName(users)).toBe('Chọn tất cả quyền của nhóm Người dùng (đã chọn 1/3)')
    expect(actionName('identity.users', 'read')).toBe('Người dùng: Xem')
  })

  it('toggles codes without duplicates and keeps unrelated ones', () => {
    expect(toggleCodes(['a', 'b'], ['b', 'c'], true)).toEqual(['a', 'b', 'c'])
    expect(toggleCodes(['a', 'b', 'c'], ['a', 'c'], false)).toEqual(['b'])
  })

  it('names every group and action of the known permissions in Vietnamese', () => {
    for (const code of Object.values(P)) {
      const { group, action } = parseCode(code)
      expect(groupLabel(group), group).not.toBe(group)
      expect(actionLabel(action), action).not.toBe(action)
    }
    expect(groupLabel('operations.branch_menu')).toBe('Thực đơn chi nhánh')
    expect(actionLabel('prepare')).toBe('Pha chế')
  })
})
