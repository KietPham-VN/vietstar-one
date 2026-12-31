import { AuthService } from '@vietstar/api-client/identity/auth'
import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  byText,
  click,
  currentUser,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  type RenderedApp,
  texts,
  type,
} from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

/** The search as somebody who may read and add roles opens it. */
async function openSearch(): Promise<{ app: RenderedApp; field: HTMLInputElement; dialog: HTMLElement }> {
  const app = await renderApp('/dashboard', (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser([P.rolesRead, P.rolesCreate]) })
  })
  await click(app, await findBy(app, () => byText(app.root, 'vs-quick-search button', /^Tìm trang, thao tác…/)))
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] [role="combobox"]')
  const dialog = field?.closest<HTMLElement>('[role="dialog"]')
  if (!field || !dialog) throw new Error('the search is not open')
  return { app, field, dialog }
}
const press = async (app: RenderedApp, field: HTMLElement, key: string) => {
  field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  await app.stable()
}

describe('QuickSearch', () => {
  it('says that it finds pages and actions', async () => {
    const { field, dialog } = await openSearch()
    expect(field.placeholder).toBe('Tìm trang, thao tác…')
    expect(dialog.querySelector(`#${dialog.getAttribute('aria-labelledby') ?? ''}`)?.textContent).toBe('Tìm trang và thao tác')
    expect(texts(dialog, '[role="option"]')).toEqual(
      expect.arrayContaining(['Tổng quan', 'Vai trò & phân quyền', 'Hồ sơ của tôi', 'Phiên đăng nhập', 'Xem website', 'Thêm vai trò']),
    )
  })

  it('stands at a fixed distance from the top', async () => {
    const { dialog } = await openSearch()
    expect(dialog.closest<HTMLElement>('.cdk-overlay-pane')?.style.marginTop).toBe('10vh')
  })

  it('says where records are searched when no page or action matches', async () => {
    const { app, field, dialog } = await openSearch()
    const status = dialog.querySelector('[role="status"]')
    expect(status?.textContent.trim()).toBe('')
    await type(app, field, 'Cà phê sữa')
    expect(texts(dialog, '[role="option"]')).toEqual([])
    expect(field.getAttribute('aria-expanded')).toBe('false')
    expect(status && hasText(status, 'Không có trang hoặc thao tác phù hợp.')).toBe(true)
    expect(status && hasText(status, 'được tìm trong từng danh sách')).toBe(true)
    // Nothing to open.
    await press(app, field, 'Enter')
    expect(TestBed.inject(Router).url).toBe('/dashboard')
  })

  it('opens the result the arrow keys chose, written with or without accents', async () => {
    const { app, field, dialog } = await openSearch()
    await type(app, field, 'vai tro')
    expect(texts(dialog, '[role="option"]')).toEqual(['Vai trò & phân quyền', 'Thêm vai trò'])
    await press(app, field, 'ArrowDown')
    await press(app, field, 'Enter')
    await findBy(app, () => {
      expect(TestBed.inject(Router).url).toBe('/admin/roles/new')
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })
})
