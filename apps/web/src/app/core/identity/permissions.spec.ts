import { describe, expect, it } from 'vitest'
import { P, permissionLabel } from './permissions'

describe('permissionLabel', () => {
  it('names every permission the application knows in Vietnamese', () => {
    for (const code of Object.values(P)) expect(permissionLabel(code)).not.toBe(code)
    expect(permissionLabel(P.photosManage)).toBe('Quản lý ảnh sản phẩm')
  })

  it('shows an unknown code as is, including names an object inherits', () => {
    for (const code of ['inventory.items.read', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(permissionLabel(code)).toBe(code)
    }
  })
})
