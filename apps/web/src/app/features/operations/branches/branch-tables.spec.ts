import type { MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService, type TableSchema } from '@vietstar/api-client/operations/branches'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { RecipeService } from '@vietstar/api-client/operations/recipes'
import { beforeAll, describe, expect, it, vi } from 'vitest'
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
  /** The one page of tables, in the server's order (by code). */
  tables?: TableInit[]
  /** Pages by the token that asks for them ('' for the first). */
  pages?: Record<string, { tables: TableInit[]; nextPageToken: string }>
  /** Holds every reload of the tables, after the first load, until it settles. */
  reload?: Promise<void>
  /** Holds only the reloads of the first page, so a page not loaded yet can load meanwhile. */
  reloadFirstPageOnly?: boolean
  createTable?: (request: { branchId: string; code: string; idempotencyKey: string }) => object
  updateTable?: (request: { tableId: string; code: string; expectedVersion: bigint }) => object
  setTableActive?: (request: { tableId: string; active: boolean; expectedVersion: bigint }) => object
}

/** The branch page of Q1, with the given permissions held at the branch. */
function branchPage(codes: string[], backend: Backend = {}) {
  let listed = 0
  const requests: { pageSize: number; pageToken: string }[] = []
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
      listTables: async (request) => {
        if (listed > 0 && (!backend.reloadFirstPageOnly || request.pageToken === '')) await backend.reload
        listed++
        requests.push({ pageSize: request.pageSize, pageToken: request.pageToken })
        return backend.pages?.[request.pageToken] ?? { tables: backend.tables ?? [B1, B2] }
      },
      createTable: (request) =>
        backend.createTable?.(request) ?? { table: { id: 't-9', branchId: 'b-1', code: request.code, active: true, version: 1n } },
      updateTable: (request) => backend.updateTable?.(request) ?? { table: { ...B2, code: request.code, version: 4n } },
      setTableActive: (request) => backend.setTableActive?.(request) ?? { table: { ...B2, active: request.active, version: 4n } },
    })
    router.service(MenuService, { getMenu: () => ({}), getBranchMenu: () => ({ menu: { branchId: 'b-1', categories: [] } }) })
    router.service(RecipeService, {})
  })
  return { app, listed: () => listed, requests }
}

/** The cursor footer of the tables. */
function footerOf(root: HTMLElement): HTMLElement {
  const nav = root.querySelector<HTMLElement>('vs-branch-tables nav[aria-label="Phân trang"]')
  if (!nav) throw new Error('no cursor footer')
  return nav
}

const READER = [P.branchesRead, P.menuRead]
const MANAGER = [P.branchesRead, P.menuRead, P.tablesManage]

async function shown(codes: string[], backend?: Backend) {
  const page = branchPage(codes, backend)
  const app = await page.app
  await findBy(app, () => tableByCaption(app.root, 'Bàn của chi nhánh'))
  return { app, listed: page.listed, requests: page.requests }
}

describe('BranchTables', () => {
  it('lists the tables by code with their status, read-only without the manage permission', async () => {
    const { app } = await shown(READER)
    const rows = texts(tableByCaption(app.root, 'Bàn của chi nhánh'), 'tbody tr')
    expect(rows).toEqual(['B1Ngừng sử dụng', 'B2Đang dùng'])
    expect(app.root.querySelector('#table-code')).toBeNull()
    expect(hasText(app.root, 'Đổi mã')).toBe(false)
  })

  it('pages through the tables with the token of the page before', async () => {
    const B3: TableInit = { id: 't-3', branchId: 'b-1', code: 'B3', active: true, version: 1n }
    const { app, requests } = await shown(READER, {
      pages: { '': { tables: [B1, B2], nextPageToken: 'after-b2' }, 'after-b2': { tables: [B3], nextPageToken: '' } },
    })
    expect(requests).toEqual([{ pageSize: 25, pageToken: '' }])
    const footer = app.root.querySelector<HTMLElement>('vs-branch-tables nav[aria-label="Phân trang"]')
    if (!footer) throw new Error('no cursor footer')
    await click(app, byText(footer, 'button', 'Sau'))
    await findBy(app, () => {
      expect(texts(tableByCaption(app.root, 'Bàn của chi nhánh'), 'tbody tr')).toEqual(['B3Đang dùng'])
    })
    expect(requests.at(-1)).toEqual({ pageSize: 25, pageToken: 'after-b2' })
    expect(hasText(footer, 'Trang 2')).toBe(true)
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

  for (const action of ['Đổi mã', 'Ngừng sử dụng'] as const) {
    it(`keeps "${action}" closed while the tables reload after a conflict, then uses the reloaded version`, async () => {
      let release = (): void => undefined
      const reload = new Promise<void>((resolve) => {
        release = resolve
      })
      const sent: bigint[] = []
      const tables = [B1, B2]
      const refuseStale = (version: bigint): void => {
        sent.push(version)
        if (version !== 5n) throw new ConnectError('changed', Code.Aborted)
      }
      const { app } = await shown(MANAGER, {
        tables,
        reload,
        updateTable: (request) => {
          refuseStale(request.expectedVersion)
          return { table: { ...B2, code: request.code, version: 6n } }
        },
        setTableActive: (request) => {
          refuseStale(request.expectedVersion)
          return { table: { ...B2, active: request.active, version: 6n } }
        },
      })
      tables[1] = { ...B2, version: 5n }
      const rename = () => byText(app.root, 'button', 'Đổi mã bàn B2') as HTMLButtonElement
      const stop = () => byText(app.root, 'button', 'Ngừng sử dụng bàn B2') as HTMLButtonElement
      // The last click of an attempt does not wait for the application to settle: the reload it starts is held.
      const attempt = async (): Promise<void> => {
        if (action === 'Đổi mã') {
          await click(app, rename())
          const dialog = await findBy(app, () => document.querySelector<HTMLElement>('[role="dialog"]') ?? undefined)
          if (!dialog) throw new Error('no dialog')
          await type(app, fieldByLabel(dialog, /Mã bàn/), 'B20')
          byText(dialog, 'button', 'Lưu mã bàn').click()
        } else {
          await click(app, stop())
          byText(await findBy(app, alertDialog), 'button', 'Ngừng sử dụng').click()
        }
      }

      await attempt()
      // While the reload is held the application cannot settle, so this waits without settling it.
      await vi.waitFor(() => {
        expect(sent).toEqual([3n])
        expect(rename().disabled).toBe(true)
        expect(stop().disabled).toBe(true)
      })
      release()
      await findBy(app, () => {
        expect(rename().disabled).toBe(false)
        expect(stop().disabled).toBe(false)
      })
      await attempt()
      await findBy(app, () => {
        expect(sent).toEqual([3n, 5n])
      })
    })
  }

  it('keeps a code typed while the table before it is added', async () => {
    let answer = (): void => undefined
    const added = new Promise<void>((resolve) => {
      answer = resolve
    })
    const { app } = await shown(MANAGER, {
      createTable: async (request) => {
        await added
        return { table: { id: 't-9', branchId: 'b-1', code: request.code, active: true, version: 1n } }
      },
    })
    const field = fieldByLabel(app.root, /Mã bàn mới/) as HTMLInputElement
    await type(app, field, 'B5')
    byText(app.root, 'button', 'Thêm bàn').click()
    field.value = 'B6'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    answer()
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã thêm bàn B5.')).toBe(true)
    })
    expect(field.value).toBe('B6')
  })

  for (const action of ['Đổi mã', 'Ngừng sử dụng'] as const) {
    it(`keeps "${action}" closed on a refused page when the user moves to a loaded page and back`, async () => {
      const B3: TableInit = { id: 't-3', branchId: 'b-1', code: 'B3', active: true, version: 1n }
      let release = (): void => undefined
      const refuse = (): never => {
        throw new ConnectError('changed', Code.Aborted)
      }
      const backend: Backend = {
        pages: { '': { tables: [B1, B2], nextPageToken: 'after-b2' }, 'after-b2': { tables: [B3], nextPageToken: '' } },
        updateTable: refuse,
        setTableActive: refuse,
      }
      const { app } = await shown(MANAGER, backend)
      const footer = () => footerOf(app.root)
      const rename = () => byText(app.root, 'button', 'Đổi mã bàn B3') as HTMLButtonElement
      const stop = () => byText(app.root, 'button', 'Ngừng sử dụng bàn B3') as HTMLButtonElement
      await click(app, byText(footer(), 'button', 'Sau'))
      await findBy(app, stop)
      backend.reload = new Promise<void>((resolve) => {
        release = resolve
      })
      // The last click does not wait for the application to settle: the reload it starts is held.
      if (action === 'Đổi mã') {
        await click(app, rename())
        const dialog = await findBy(app, () => document.querySelector<HTMLElement>('[role="dialog"]') ?? undefined)
        if (!dialog) throw new Error('no dialog')
        await type(app, fieldByLabel(dialog, /Mã bàn/), 'B30')
        byText(dialog, 'button', 'Lưu mã bàn').click()
      } else {
        await click(app, stop())
        byText(await findBy(app, alertDialog), 'button', 'Ngừng sử dụng').click()
      }
      await vi.waitFor(() => {
        expect(rename().disabled).toBe(true)
        expect(stop().disabled).toBe(true)
      })
      byText(footer(), 'button', 'Trước').click()
      await vi.waitFor(() => {
        expect(hasText(footer(), 'Trang 1')).toBe(true)
      })
      byText(footer(), 'button', 'Sau').click()
      await vi.waitFor(() => {
        expect(hasText(footer(), 'Trang 2')).toBe(true)
        expect(rename().disabled).toBe(true)
        expect(stop().disabled).toBe(true)
      })
      release()
      // The rows read again open the changes, on the page the user is on.
      await findBy(app, () => {
        expect(rename().disabled).toBe(false)
        expect(hasText(footer(), 'Trang 2')).toBe(true)
      })
    })
  }

  it('keeps a refused row closed when a page not loaded yet arrives before the first page reloads', async () => {
    const B3: TableInit = { id: 't-3', branchId: 'b-1', code: 'B3', active: true, version: 1n }
    let release = (): void => undefined
    const backend: Backend = {
      pages: { '': { tables: [B1, B2], nextPageToken: 'after-b2' }, 'after-b2': { tables: [B3], nextPageToken: '' } },
      reloadFirstPageOnly: true,
      setTableActive: () => {
        throw new ConnectError('changed', Code.Aborted)
      },
    }
    const { app } = await shown(MANAGER, backend)
    const footer = () => footerOf(app.root)
    backend.reload = new Promise<void>((resolve) => {
      release = resolve
    })
    await click(app, byText(app.root, 'button', 'Ngừng sử dụng bàn B2'))
    byText(await findBy(app, alertDialog), 'button', 'Ngừng sử dụng').click()
    const stop = () => byText(app.root, 'button', 'Ngừng sử dụng bàn B2') as HTMLButtonElement
    await vi.waitFor(() => {
      expect(stop().disabled).toBe(true)
    })
    byText(footer(), 'button', 'Sau').click()
    await vi.waitFor(() => {
      expect(hasText(app.root, 'B3')).toBe(true)
    })
    byText(footer(), 'button', 'Trước').click()
    await vi.waitFor(() => {
      expect(hasText(footer(), 'Trang 1')).toBe(true)
      expect(stop().disabled).toBe(true)
    })
    release()
    await findBy(app, () => {
      expect(stop().disabled).toBe(false)
    })
  })

  it('locks the new code while the rename is saved', async () => {
    let answer = (): void => undefined
    const saved = new Promise<void>((resolve) => {
      answer = resolve
    })
    const { app } = await shown(MANAGER, {
      updateTable: async (request) => {
        await saved
        return { table: { ...B2, code: request.code, version: 4n } }
      },
    })
    await click(app, byText(app.root, 'button', 'Đổi mã bàn B2'))
    const dialog = await findBy(app, () => document.querySelector<HTMLElement>('[role="dialog"]') ?? undefined)
    if (!dialog) throw new Error('no dialog')
    await type(app, fieldByLabel(dialog, /Mã bàn/), 'B20')
    byText(dialog, 'button', 'Lưu mã bàn').click()
    await vi.waitFor(() => {
      expect(dialog.querySelector('fieldset')?.disabled).toBe(true)
    })
    answer()
    await findBy(app, () => {
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })
  })
})
