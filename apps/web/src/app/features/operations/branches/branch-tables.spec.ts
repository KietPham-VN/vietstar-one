import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService, type TableSchema } from '@vietstar/api-client/operations/branches'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { RecipeService } from '@vietstar/api-client/operations/recipes'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  alertDialog,
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  tableByCaption,
  texts,
  type,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }
type TableInit = MessageInitShape<typeof TableSchema>
const B2: TableInit = { id: 't-2', branchId: 'b-1', code: 'B2', active: true, version: 3n }
const B1: TableInit = { id: 't-1', branchId: 'b-1', code: 'B1', active: false, version: 1n }

interface Backend {
  tables?: TableInit[]
  createTable?: (request: { branchId: string; code: string; idempotencyKey: string }) => object
  updateTable?: (request: { tableId: string; code: string; expectedVersion: bigint }) => object
  setTableActive?: (request: { tableId: string; active: boolean; expectedVersion: bigint }) => object
}

/** The branch page of Q1, with the given permissions held at the branch. */
function branchPage(codes: string[], backend: Backend = {}) {
  let listed = 0
  const app = renderApp('/operations/branches/Q1', (router) => {
    router.service(AuthService, {
      getCurrentUser: () => ({
        user: currentUser([]).user,
        permissions: codes.map((code) => ({ code, scope: { kind: ScopeKind.BRANCH, resourceType: 'branch', resourceId: 'b-1' } })),
        csrfToken: 'csrf',
      }),
    })
    router.service(BranchService, {
      listBranches: () => ({ branches: [Q1] }),
      listTables: () => {
        listed++
        return { tables: backend.tables ?? [B2, B1] }
      },
      createTable: (request) =>
        backend.createTable?.(request) ?? { table: { id: 't-9', branchId: 'b-1', code: request.code, active: true, version: 1n } },
      updateTable: (request) => backend.updateTable?.(request) ?? { table: { ...B2, code: request.code, version: 4n } },
      setTableActive: (request) => backend.setTableActive?.(request) ?? { table: { ...B2, active: request.active, version: 4n } },
    })
    router.service(MenuService, { getMenu: () => ({}), getBranchMenu: () => ({ menu: { branchId: 'b-1', categories: [] } }) })
    router.service(RecipeService, {})
  })
  return { app, listed: () => listed }
}

const READER = [P.branchesRead, P.menuRead]
const MANAGER = [P.branchesRead, P.menuRead, P.tablesManage]

async function shown(codes: string[], backend?: Backend) {
  const page = branchPage(codes, backend)
  const app = await page.app
  await findBy(app, () => tableByCaption(app.root, 'Bàn của chi nhánh'))
  return { app, listed: page.listed }
}

describe('BranchTables', () => {
  it('lists the tables by code with their status, read-only without the manage permission', async () => {
    const { app } = await shown(READER)
    const rows = texts(tableByCaption(app.root, 'Bàn của chi nhánh'), 'tbody tr')
    expect(rows).toEqual(['B1Ngừng sử dụng', 'B2Đang dùng'])
    expect(app.root.querySelector('#table-code')).toBeNull()
    expect(hasText(app.root, 'Đổi mã')).toBe(false)
  })

  it('shows the empty state, with a hint for a manager', async () => {
    const page = branchPage(MANAGER, { tables: [] })
    const app = await page.app
    await findBy(app, () => {
      expect(hasText(app.root, 'Chi nhánh chưa có bàn')).toBe(true)
      expect(hasText(app.root, 'Thêm bàn bằng mã bàn, ví dụ B1.')).toBe(true)
    })
  })

  it('adds a table with its code and an idempotency key, after checking the code', async () => {
    const sent: { branchId: string; code: string; idempotencyKey: string }[] = []
    const { app, listed } = await shown(MANAGER, {
      createTable: (request) => {
        sent.push(request)
        return { table: { id: 't-9', branchId: 'b-1', code: request.code, active: true, version: 1n } }
      },
    })
    await click(app, byText(app.root, 'button', 'Thêm bàn'))
    expect(hasText(app.root, 'Vui lòng nhập')).toBe(true)
    await type(app, fieldByLabel(app.root, /Mã bàn mới/), 'B12345678901')
    await click(app, byText(app.root, 'button', 'Thêm bàn'))
    expect(hasText(app.root, 'Tối đa 10 ký tự.')).toBe(true)
    expect(sent).toHaveLength(0)

    const before = listed()
    await type(app, fieldByLabel(app.root, /Mã bàn mới/), ' B5 ')
    await click(app, byText(app.root, 'button', 'Thêm bàn'))
    await findBy(app, () => {
      expect(sent).toHaveLength(1)
    })
    expect(sent[0]).toMatchObject({ branchId: 'b-1', code: 'B5' })
    expect(sent[0]?.idempotencyKey).not.toBe('')
    await findBy(app, () => {
      expect(listed()).toBeGreaterThan(before)
    })
    expect((fieldByLabel(app.root, /Mã bàn mới/) as HTMLInputElement).value).toBe('')
  })

  it('names a duplicate code', async () => {
    const { app } = await shown(MANAGER, {
      createTable: () => {
        throw new ConnectError('exists', Code.AlreadyExists)
      },
    })
    await type(app, fieldByLabel(app.root, /Mã bàn mới/), 'B2')
    await click(app, byText(app.root, 'button', 'Thêm bàn'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Chi nhánh đã có bàn với mã này.')).toBe(true)
    })
  })

  it('changes a code from the version shown', async () => {
    const sent: { tableId: string; code: string; expectedVersion: bigint }[] = []
    const { app } = await shown(MANAGER, {
      updateTable: (request) => {
        sent.push(request)
        return { table: { ...B2, code: request.code, version: 4n } }
      },
    })
    await click(app, byText(app.root, 'button', 'Đổi mã bàn B2'))
    const dialog = await findBy(app, () => document.querySelector<HTMLElement>('[role="dialog"]') ?? undefined)
    if (!dialog) throw new Error('no dialog')
    const field = fieldByLabel(dialog, /Mã bàn/) as HTMLInputElement
    expect(field.value).toBe('B2')
    await type(app, field, 'B20')
    await click(app, byText(dialog, 'button', 'Lưu mã bàn'))
    await findBy(app, () => {
      expect(sent).toEqual([expect.objectContaining({ tableId: 't-2', code: 'B20', expectedVersion: 3n })])
    })
    await findBy(app, () => {
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })
  })

  it('deactivates and reactivates a table after confirmation', async () => {
    const sent: { tableId: string; active: boolean; expectedVersion: bigint }[] = []
    const { app } = await shown(MANAGER, {
      setTableActive: (request) => {
        sent.push(request)
        return { table: { ...B2, active: request.active, version: 4n } }
      },
    })
    await click(app, byText(app.root, 'button', 'Ngừng sử dụng bàn B2'))
    await click(app, byText(await findBy(app, alertDialog), 'button', 'Ngừng sử dụng'))
    await findBy(app, () => {
      expect(sent).toEqual([expect.objectContaining({ tableId: 't-2', active: false, expectedVersion: 3n })])
    })

    await click(app, byText(app.root, 'button', 'Dùng lại bàn B1'))
    await click(app, byText(await findBy(app, alertDialog), 'button', 'Dùng lại'))
    await findBy(app, () => {
      expect(sent.at(-1)).toMatchObject({ tableId: 't-1', active: true, expectedVersion: 1n })
    })
  })

  it('closes a status change that raced another one, so the next attempt uses the reloaded version', async () => {
    const sent: bigint[] = []
    const tables = [B2, B1]
    const { app, listed } = await shown(MANAGER, {
      tables,
      setTableActive: (request) => {
        sent.push(request.expectedVersion)
        if (request.expectedVersion !== 5n) throw new ConnectError('changed', Code.Aborted)
        return { table: { ...B2, active: request.active, version: 6n } }
      },
    })
    tables[0] = { ...B2, version: 5n }
    const before = listed()
    await click(app, byText(app.root, 'button', 'Ngừng sử dụng bàn B2'))
    await click(app, byText(await findBy(app, alertDialog), 'button', 'Ngừng sử dụng'))
    await findBy(app, () => {
      expect(listed()).toBeGreaterThan(before)
      expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    })
    expect(hasText(app.root, 'Bàn vừa được thay đổi ở nơi khác.')).toBe(true)

    await click(app, byText(app.root, 'button', 'Ngừng sử dụng bàn B2'))
    await click(app, byText(await findBy(app, alertDialog), 'button', 'Ngừng sử dụng'))
    await findBy(app, () => {
      expect(sent).toEqual([3n, 5n])
    })
  })

  it('closes a rename that raced another one and says why on the panel', async () => {
    const { app } = await shown(MANAGER, {
      updateTable: () => {
        throw new ConnectError('changed', Code.Aborted)
      },
    })
    await click(app, byText(app.root, 'button', 'Đổi mã bàn B2'))
    const dialog = await findBy(app, () => document.querySelector<HTMLElement>('[role="dialog"]') ?? undefined)
    if (!dialog) throw new Error('no dialog')
    await type(app, fieldByLabel(dialog, /Mã bàn/), 'B20')
    await click(app, byText(dialog, 'button', 'Lưu mã bàn'))
    await findBy(app, () => {
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })
    expect(hasText(app.root, 'Bàn vừa được thay đổi ở nơi khác.')).toBe(true)
  })
})
