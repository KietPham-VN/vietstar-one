import type { MessageInitShape } from '@bufbuild/protobuf'
import { AuditService, type ListAuditRecordsRequest, type AuditRecordSchema } from '@vietstar/api-client/identity/audit'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  allByText,
  byText,
  click,
  currentUser,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  tableByCaption,
  texts,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'
import { auditActionLabel, auditResourceTypeLabel } from './audit-labels'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const USER = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee01'
const SESSION = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee02'
const REQUEST = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee03'

const RECORDS: MessageInitShape<typeof AuditRecordSchema>[] = [
  {
    id: 'a-1',
    action: 'identity.login.succeeded',
    resourceType: 'identity.session',
    resourceId: SESSION,
    actorId: USER,
    actorName: 'Nguyễn Lan',
    requestId: REQUEST,
  },
  { id: 'a-2', action: 'identity.admin.bootstrapped', resourceType: 'identity.user', resourceId: USER, actorId: '', requestId: REQUEST },
  { id: 'a-3', action: 'identity.future.thing', resourceType: 'identity.future', resourceId: USER, actorId: USER, requestId: REQUEST },
]

async function backend(path = '/admin/audit') {
  const requests: ListAuditRecordsRequest[] = []
  const app = await renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser([P.auditRead]) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(AuditService, {
      listAuditRecords: (request) => {
        requests.push(request)
        return { records: RECORDS, nextPageToken: '' }
      },
    })
  })
  const table = await findBy(app, () => tableByCaption(app.root, 'Nhật ký kiểm tra'))
  await findBy(app, () => {
    expect(table.querySelectorAll('tbody tr:not(.ant-table-measure-now)').length).toBeGreaterThan(0)
  })
  return { app, table, requests }
}

function rowOf(table: HTMLTableElement, text: string): HTMLTableRowElement {
  const row = [...table.querySelectorAll('tbody tr')].find((tr) => hasText(tr, text))
  if (!(row instanceof HTMLTableRowElement)) throw new Error(`no row with ${text}`)
  return row
}

/** A row's cell by column: 1 action, 2 resource. */
function cellOf(row: HTMLTableRowElement, column: number): HTMLTableCellElement {
  const cell = row.cells.item(column)
  if (!cell) throw new Error(`no cell ${String(column)}`)
  return cell
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('audit labels', () => {
  it('names known actions and resource types in Vietnamese and leaves unknown ones alone', () => {
    expect(auditActionLabel('identity.login.succeeded')).toBe('Đăng nhập thành công')
    expect(auditActionLabel('identity.role.assigned')).toBe('Gán vai trò')
    expect(auditActionLabel('identity.future.thing')).toBeUndefined()
    expect(auditResourceTypeLabel('identity.permission_grant')).toBe('Quyền cấp trực tiếp')
    expect(auditResourceTypeLabel('identity.future')).toBeUndefined()
  })
})

describe('audit page', () => {
  it('shows actions and resource types in words, with the recorded values kept', async () => {
    const { table } = await backend()
    const login = rowOf(table, 'Đăng nhập thành công')
    expect(hasText(cellOf(login, 1), 'identity.login.succeeded')).toBe(true)
    // The resource cell, on its own: the action's code must not satisfy these checks.
    const resource = cellOf(login, 2)
    expect(texts(resource, 'div, code').slice(0, 2)).toEqual(['Phiên đăng nhập', 'identity.session'])
    // Unknown action and type: shown as recorded.
    const unknown = rowOf(table, 'identity.future.thing')
    expect(texts(cellOf(unknown, 2), 'code').at(0)).toBe('identity.future')
  })

  it('shows long identifiers short, with the full value on hover and in the copy button', async () => {
    const { table } = await backend()
    const login = rowOf(table, 'Đăng nhập thành công')
    expect(hasText(login, '…c0ffee03')).toBe(true)
    expect(hasText(login, REQUEST)).toBe(false)
    expect(login.querySelector(`[title="${REQUEST}"]`)).not.toBeNull()
    expect(allByText(login, 'button', `Sao chép mã yêu cầu ${REQUEST}`)).toHaveLength(1)
    expect(allByText(login, 'button', `Sao chép mã đối tượng ${SESSION}`)).toHaveLength(1)
  })

  it('copies the full identifier exactly', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { app, table } = await backend()
    await click(app, byText(rowOf(table, 'Đăng nhập thành công'), 'button', `Sao chép mã yêu cầu ${REQUEST}`))
    expect(writeText).toHaveBeenCalledWith(REQUEST)
  })

  it('names the actor instead of showing an identifier', async () => {
    const { table } = await backend()
    const login = rowOf(table, 'Đăng nhập thành công')
    expect(hasText(login, 'Nguyễn Lan')).toBe(true)
    expect(hasText(login, '…c0ffee01')).toBe(false)
    expect(login.querySelector(`[title="${USER}"]`)?.textContent.trim()).toBe('Nguyễn Lan')
    // The user is not found: no name, and still no identifier.
    const unknown = rowOf(table, 'identity.future.thing')
    expect(hasText(unknown, 'Không rõ người dùng')).toBe(true)
  })

  it('says when no actor is recorded', async () => {
    const { table } = await backend()
    const bootstrap = rowOf(table, 'Tạo quản trị viên đầu tiên')
    expect(hasText(bootstrap, 'Hệ thống')).toBe(true)
    expect(hasText(bootstrap, 'Không ghi nhận người thực hiện')).toBe(true)
    expect(hasText(rowOf(table, 'Đăng nhập thành công'), 'Hệ thống')).toBe(false)
  })

  it('filters by the full resource identifier from the short link', async () => {
    const { app, table, requests } = await backend()
    const link = byText(rowOf(table, 'Đăng nhập thành công'), 'a', '…c0ffee02 (lọc theo đối tượng này)')
    await click(app, link)
    await findBy(app, () => {
      expect(requests.at(-1)?.resourceId).toBe(SESSION)
    })
  })
})
