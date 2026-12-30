import { Code } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { beforeAll, describe, expect, it } from 'vitest'
import { dialogNamed, nextPage, pagedAnswer, part, recorder, refused, renderStaff, rowTexts } from '../../../../testing/operations-menu'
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
function listings() {
  return [
    {
      itemId: 'i-1',
      name: 'Cà phê sữa',
      categoryName: 'Cà phê',
      active: true,
      soldOut: true,
      sizes: [
        { variantId: 'v-1', name: 'M', active: true, defaultPriceVnd: 29_000n, branchPriceVnd: 32_000n },
        { variantId: 'v-2', name: 'L', active: false, defaultPriceVnd: 35_000n },
      ],
    },
    {
      itemId: 'i-2',
      name: 'Bạc xỉu',
      categoryName: 'Cà phê',
      active: false,
      soldOut: false,
      sizes: [{ variantId: 'v-3', name: '', active: true, defaultPriceVnd: 30_000n }],
    },
  ]
}

function toppings() {
  return [
    {
      groupId: 'g-1',
      name: 'Topping',
      minSelected: 0,
      maxSelected: 2,
      modifiers: [{ modifierId: 'm-1', name: 'Trân châu', priceVnd: 5_000n, soldOut: true }],
    },
  ]
}

/** What a branch command answers: the branch's settings after it, which the page does not read. */
const SETTINGS = { settings: { branchId: 'b-1' } }

async function branchMenu(
  atBranch: readonly PermissionCode[],
  commands: object = {},
  code = 'Q1',
  elsewhere: readonly PermissionCode[] = [],
) {
  const app = await renderStaff(`/operations/branches/${code}/menu`, { atBranch, elsewhere }, (router) => {
    router.service(MenuService, {
      listBranchMenuItems: () => ({ items: listings() }),
      listBranchModifierGroups: () => ({ modifierGroups: toppings() }),
      ...commands,
    })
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
        'Cà phê sữaCà phêHết hàngÁp dụng cho mọi cỡ Có hàng lại Cà phê sữa Ngừng bán tại chi nhánh Cà phê sữa',
        'Cà phê sữa, cỡ: M | 29.000 | 32.000 Giá riêng của chi nhánh | Đặt giá Cà phê sữa M',
        'Cà phê sữa, cỡ: L Ngừng bán | 35.000 | 35.000 Theo giá mặc định | Đặt giá Cà phê sữa L',
        'Bạc xỉuCà phêNgừng bánÁp dụng cho mọi cỡ Báo hết hàng Bạc xỉu Ngừng bán tại chi nhánh Bạc xỉu',
        'Bạc xỉu, cỡ: Một cỡ | 30.000 | 30.000 Theo giá mặc định | Đặt giá Bạc xỉu',
      ])
    })
    expect(rowTexts(tableByCaption(app.root, 'Tùy chọn tại chi nhánh'))).toEqual([
      'Topping | Trân châu | 5.000 | Hết hàng Có hàng lại Trân châu',
    ])
    expect(byText(app.root, 'a', 'Quay lại Chi nhánh Q1').getAttribute('href')).toBe('/operations/branches/Q1')
  })

  it('sets a branch price, refusing an invalid one, and returns a size to its default price', async () => {
    const { sent, answer } = recorder()
    const app = await branchMenu(MANAGER, { setBranchVariantPrice: answer('price', SETTINGS) })
    await findBy(app, () => items())
    await click(app, byText(app.root, 'button', 'Đặt giá Cà phê sữa L'))
    const dialog = await dialogNamed(app, 'Giá tại chi nhánh: Cà phê sữa · L')
    expect(hasText(dialog, 'Giá mặc định: 35.000. Cỡ này đang theo giá mặc định')).toBe(true)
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
    expect(hasText(own, 'Giá mặc định: 29.000. Cỡ này đang có giá riêng')).toBe(true)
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
      setBranchModifierSoldOut: answer('modifier', SETTINGS),
    })
    await findBy(app, () => items())
    await click(app, byText(app.root, 'button', 'Báo hết hàng Bạc xỉu'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Không thể thực hiện thao tác ở trạng thái hiện tại.')).toBe(true)
    })
    await click(app, byText(app.root, 'button', 'Có hàng lại Trân châu'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Tùy chọn đã có hàng lại.')).toBe(true)
    })
    expect(sent['item']).toEqual([expect.objectContaining({ branchId: 'b-1', itemId: 'i-2', soldOut: true })])
    expect(sent['modifier']).toEqual([expect.objectContaining({ branchId: 'b-1', modifierId: 'm-1', soldOut: false })])
  })

  it('unlists an item after confirmation', async () => {
    const { sent, answer } = recorder()
    const app = await branchMenu(MANAGER, {
      setBranchItemSoldOut: answer('item', SETTINGS),
      unlistBranchMenuItem: answer('unlist', SETTINGS),
    })
    await findBy(app, () => items())
    await click(app, byText(app.root, 'button', 'Có hàng lại Cà phê sữa'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Món đã có hàng lại.')).toBe(true)
    })
    await click(app, byText(app.root, 'button', 'Ngừng bán tại chi nhánh Cà phê sữa'))
    const dialog = await dialogNamed(app, 'Ngừng bán Cà phê sữa tại chi nhánh?', 'alertdialog')
    await click(app, byText(dialog, 'button', 'Ngừng bán'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã ngừng bán món tại chi nhánh.')).toBe(true)
    })
    expect(sent['unlist']).toEqual([expect.objectContaining({ branchId: 'b-1', itemId: 'i-1' })])
    expect(sent['item']).toEqual([expect.objectContaining({ itemId: 'i-1', soldOut: false })])
  })

  it('pages through the items and the modifier groups with the token of the page before', async () => {
    const [milk, bacXiu] = listings()
    const itemPages = pagedAnswer([{ items: [milk] }, { items: [bacXiu] }])
    const groups = pagedAnswer([{ modifierGroups: toppings() }, { modifierGroups: [{ ...toppings()[0], groupId: 'g-4', name: 'Đá' }] }])
    const app = await branchMenu(MANAGER, { listBranchMenuItems: itemPages.answer, listBranchModifierGroups: groups.answer })
    await findBy(app, () => items())
    const listed = part(app.root, 'vs-branch-menu-items')
    const modifiers = part(app.root, 'vs-branch-modifiers-panel')
    expect(hasText(listed, 'Bạc xỉu')).toBe(false)
    await nextPage(app, listed)
    await findBy(app, () => {
      expect(hasText(listed, 'Bạc xỉu')).toBe(true)
    })
    expect(hasText(listed, 'Trang 2')).toBe(true)
    await nextPage(app, modifiers)
    await findBy(app, () => {
      expect(rowTexts(tableByCaption(modifiers, 'Tùy chọn tại chi nhánh'))).toEqual([
        'Đá | Trân châu | 5.000 | Hết hàng Có hàng lại Trân châu',
      ])
    })
    expect(itemPages.requests).toEqual([
      { pageToken: '', pageSize: 25 },
      { pageToken: 'page-1', pageSize: 25 },
    ])
    expect(groups.requests.at(-1)).toEqual({ pageToken: 'page-1', pageSize: 25 })
  })

  it('is read-only with operations.menu.read alone at the branch', async () => {
    const app = await branchMenu([P.branchesRead, P.menuRead])
    await findBy(app, () => items())
    expect(hasText(app.root, 'Đặt giá')).toBe(false)
    expect(hasText(app.root, 'Báo hết hàng')).toBe(false)
    expect(hasText(app.root, 'Áp dụng cho mọi cỡ')).toBe(false)
    // The availability and both prices stay readable.
    expect(rowTexts(items()).slice(0, 2)).toEqual([
      'Cà phê sữaCà phêHết hàng',
      'Cà phê sữa, cỡ: M | 29.000 | 32.000 Giá riêng của chi nhánh | ',
    ])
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
