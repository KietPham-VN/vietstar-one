import { describe, expect, it } from 'vitest'
import { IDENTITY_AUDIT } from './audit-labels'

describe('identity audit options', () => {
  it('lists every action once, under its business area', () => {
    expect(IDENTITY_AUDIT.groups.map(({ label, actions }) => [label, actions.length])).toEqual([
      ['Đăng nhập và phiên', 6],
      ['Người dùng', 5],
      ['Vai trò và quyền', 8],
      ['Quản trị hệ thống', 2],
    ])
  })
})
