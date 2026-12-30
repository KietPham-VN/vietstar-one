import { describe, expect, it } from 'vitest'
import { compareCodeUnits } from '../format/text'
import { permissionLabel } from './labels'
import { P } from './permissions'

describe('permissionLabel', () => {
  it('names every permission the application knows in Vietnamese', () => {
    for (const code of Object.values(P)) expect(permissionLabel(code)).not.toBe(code)
    expect(permissionLabel(P.photosManage)).toBe('Quản lý ảnh sản phẩm')
  })

  it('names the 20 operations permissions of the server catalog (OperationsPermissions.cs)', () => {
    const operations = Object.values(P).filter((code) => code.startsWith('operations.'))
    expect(operations.toSorted(compareCodeUnits)).toEqual(
      [
        'operations.branches.read',
        'operations.branches.manage',
        'operations.tables.manage',
        'operations.menu.read',
        'operations.menu.manage',
        'operations.branch_menu.manage',
        'operations.ingredients.read',
        'operations.ingredients.manage',
        'operations.recipes.read',
        'operations.recipes.manage',
        'operations.stock.read',
        'operations.stock.receive',
        'operations.orders.read',
        'operations.orders.create',
        'operations.orders.prepare',
        'operations.payments.collect',
        'operations.shifts.read',
        'operations.shifts.open',
        'operations.reports.sales',
        'operations.audit.read',
      ].toSorted(compareCodeUnits),
    )
    expect(permissionLabel('operations.orders.prepare')).toBe('Pha chế và giao món (trừ nguyên liệu)')
    expect(new Set(operations.map(permissionLabel)).size).toBe(20)
  })

  it('shows an unknown code as is, including names an object inherits', () => {
    for (const code of ['inventory.items.read', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(permissionLabel(code)).toBe(code)
    }
  })
})
