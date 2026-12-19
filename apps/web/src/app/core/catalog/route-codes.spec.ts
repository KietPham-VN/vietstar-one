import { ProductCategory, ProductCondition, ProductStatus } from '@vietstar/api-client/catalog'
import { UserStatus } from '@vietstar/api-client/identity'
import { describe, expect, it } from 'vitest'
import { USER_STATUS_FILTERS } from '../identity/labels'
import { CATEGORY_CODES, CONDITION_CODES, STATUS_CODES } from './catalog'

// Ported from 213da57:apps/web/src/route-codes.test.ts.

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
      const byValue = (a: number, b: number) => a - b
      expect(Object.values<number>(codes).toSorted(byValue)).toEqual(values(e).toSorted(byValue))
    }
  })
})
