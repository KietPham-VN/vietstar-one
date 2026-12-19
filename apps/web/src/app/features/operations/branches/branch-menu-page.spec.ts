import { Code } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { beforeAll, describe, expect, it } from 'vitest'
import { dialogNamed, menuFixture, recorder, refused, renderStaff, rowTexts } from '../../../../testing/operations-menu'
import {
  byText,
  click,
  fieldByLabel,
  findBy,
  hasText,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  tableByCaption,
  type,
} from '../../../../testing/render-app'
import { P, type PermissionCode } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const MANAGER = [P.branchesRead, P.menuRead, P.branchMenuManage]

/** Q1 sells Cà phê sữa (its M at 32.000 there, sold out) and Bạc xỉu (stopped company-wide); Trân châu is sold out. */
function settings() {
  return {
    settings: {
      branchId: 'b-1',
      items: [
        { itemId: 'i-1', soldOut: true },
        { itemId: 'i-2', soldOut: false },
        { itemId: 'gone', soldOut: false },
      ],
      prices: [{ variantId: 'v-1', priceVnd: 32_000n }],
      soldOutModifierIds: ['m-1'],
    },
  }
}

async function branchMenu(
  atBranch: readonly PermissionCode[],
  commands: object = {},
  code = 'Q1',
  elsewhere: readonly PermissionCode[] = [],
) {
  const app = await renderStaff(`/operations/branches/${code}/menu`, { atBranch, elsewhere }, (router) => {
    router.service(MenuService, { getMenu: () => menuFixture(), getBranchMenuSettings: () => settings(), ...commands })
  })
  await findBy(app, () => {
    expect(app.root.querySelector('vs-page-header, vs-empty-state, vs-permission-denied-state')).not.toBeNull()
  })
  return app
}

const items = () => tableByCaption(document.body, 'Món đang bán tại chi nhánh')

describe('BranchMenuPage', () => {
  it('shows the price in force per size, the sold-out marks and the modifiers', async () => {
    const app = await branchMenu(MANAGER)
    await findBy(app, () => {
      expect(rowTexts(items())).toEqual([
        'Cà phê sữaCà phê | M | 29.000 | 32.000 Giá chi nhánh Đặt giá Cà phê sữa M | Hết hàng Có hàng lại: Cà phê sữa Ngừng bán tại chi nhánh: Cà phê sữa',
        ' | L Ngừng bán | 35.000 | 35.000 Giá mặc định Đặt giá Cà phê sữa L | ',
        'Bạc xỉuCà phê | Một cỡ | 30.000 | 30.000 Giá mặc định Đặt giá Bạc xỉu | Ngừng bán Báo hết hàng: Bạc xỉu Ngừng bán tại chi nhánh: Bạc xỉu',
      ])
    })
    expect(rowTexts(tableByCaption(app.root, 'Tùy chọn tại chi nhánh'))).toEqual([
      'Topping | Trân châu | 5.000 | Hết hàng Có hàng lại: Trân châu',
    ])
    expect(byText(app.root, 'a', 'Về chi nhánh').getAttribute('href')).toBe('/operations/branches/Q1')
  })

  it('sets a branch price, refusing an invalid one, and returns a size to its default price', async () => {
    const { sent, answer } = recorder()
    const app = await branchMenu(MANAGER, { setBranchVariantPrice: answer('price', { settings: settings().settings }) })
    await findBy(app, () => items())
    await click(app, byText(app.root, 'button', 'Đặt giá Cà phê sữa L'))
    const dialog = await dialogNamed(app, 'Giá tại chi nhánh: Cà phê sữa · L')
    expect(hasText(dialog, 'Giá mặc định: 35.000')).toBe(true)
    expect(hasText(dialog, 'Dùng giá mặc định')).toBe(false)
    const price = fieldByLabel(dialog, 'Giá tại chi nhánh (VND)') as HTMLInputElement
    expect(price.value).toBe('35.000')
    await type(app, price, '100.000.001')
    await click(app, byText(dialog, 'button', 'Lưu giá'))
    expect(hasText(dialog, 'Nhập giá từ 0 đến 100.000.000, ví dụ 29.000.')).toBe(true)
    await type(app, price, '38.000')
    await click(app, byText(dialog, 'button', 'Lưu giá'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu giá tại chi nhánh.')).toBe(true)
    })
    await click(app, byText(app.root, 'button', 'Đặt giá Cà phê sữa M'))
    const own = await dialogNamed(app, 'Giá tại chi nhánh: Cà phê sữa · M')
    expect((fieldByLabel(own, 'Giá tại chi nhánh (VND)') as HTMLInputElement).value).toBe('32.000')
    await click(app, byText(own, 'button', 'Dùng giá mặc định'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã dùng lại giá mặc định.')).toBe(true)
    })
    expect(sent['price']).toEqual([
      expect.objectContaining({ branchId: 'b-1', variantId: 'v-2', priceVnd: 38_000n }),
      expect.objectContaining({ branchId: 'b-1', variantId: 'v-1' }),
    ])
    // Without a price the default applies again.
    expect(sent['price']?.[1]).not.toHaveProperty('priceVnd', expect.anything())
  })

  it('marks an item and a modifier sold out or back in stock, showing a refusal', async () => {
    const { sent, answer } = recorder()
    const app = await branchMenu(MANAGER, {
      setBranchItemSoldOut: answer('item', refused(Code.FailedPrecondition)),
      setBranchModifierSoldOut: answer('modifier', { settings: settings().settings }),
    })
    await findBy(app, () => items())
    await click(app, byText(app.root, 'button', 'Báo hết hàng: Bạc xỉu'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Không thể thực hiện thao tác ở trạng thái hiện tại.')).toBe(true)
    })
    await click(app, byText(app.root, 'button', 'Có hàng lại: Trân châu'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Tùy chọn đã có hàng lại.')).toBe(true)
    })
    expect(sent['item']).toEqual([expect.objectContaining({ branchId: 'b-1', itemId: 'i-2', soldOut: true })])
    expect(sent['modifier']).toEqual([expect.objectContaining({ branchId: 'b-1', modifierId: 'm-1', soldOut: false })])
  })

  it('unlists an item after confirmation', async () => {
    const { sent, answer } = recorder()
    const app = await branchMenu(MANAGER, {
      setBranchItemSoldOut: answer('item', { settings: settings().settings }),
      unlistBranchMenuItem: answer('unlist', { settings: settings().settings }),
    })
    await findBy(app, () => items())
    await click(app, byText(app.root, 'button', 'Có hàng lại: Cà phê sữa'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Món đã có hàng lại.')).toBe(true)
    })
    await click(app, byText(app.root, 'button', 'Ngừng bán tại chi nhánh: Cà phê sữa'))
    const dialog = await dialogNamed(app, 'Ngừng bán Cà phê sữa tại chi nhánh?', 'alertdialog')
    await click(app, byText(dialog, 'button', 'Ngừng bán'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã ngừng bán món tại chi nhánh.')).toBe(true)
    })
    expect(sent['unlist']).toEqual([expect.objectContaining({ branchId: 'b-1', itemId: 'i-1' })])
    expect(sent['item']).toEqual([expect.objectContaining({ itemId: 'i-1', soldOut: false })])
  })

  it('is read-only with operations.menu.read alone at the branch', async () => {
    const app = await branchMenu([P.branchesRead, P.menuRead])
    await findBy(app, () => items())
    expect(hasText(app.root, 'Đặt giá')).toBe(false)
    expect(hasText(app.root, 'Báo hết hàng')).toBe(false)
  })

  it('refuses a branch where the user may not read the menu', async () => {
    const denied = await branchMenu([P.branchesRead], {}, 'Q1', [P.menuRead])
    expect(denied.root.querySelector('vs-permission-denied-state')).not.toBeNull()
  })

  it('names an unknown branch', async () => {
    const app = await branchMenu(MANAGER, {}, 'Q9')
    expect(hasText(app.root, 'Không tìm thấy chi nhánh')).toBe(true)
  })
})
