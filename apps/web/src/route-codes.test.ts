import { ProductCategory, ProductCondition, ProductStatus } from '@vietstar/api-client/catalog'
import { UserStatus } from '@vietstar/api-client/identity'
import { describe, expect, it } from 'vite-plus/test'
import { USER_STATUS_FILTERS } from './features/identity/users/user-status-filters'
import { CATEGORY_CODES, CONDITION_CODES, STATUS_CODES } from './lib/catalog'

/** Every value of a protobuf enum except UNSPECIFIED (0). */
function values(e: Record<string, string | number>): number[] {
  return Object.values(e).filter((v): v is number => typeof v === 'number' && v !== 0)
}

describe('URL codes', () => {
  it('cover every enum value exactly once', () => {
    for (const [codes, e] of [
      [CATEGORY_CODES, ProductCategory],
      [CONDITION_CODES, ProductCondition],
      [STATUS_CODES, ProductStatus],
      [USER_STATUS_FILTERS, UserStatus],
    ] as const) {
      expect(Object.values(codes).sort()).toEqual(values(e).sort())
    }
  })
})
