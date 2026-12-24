import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { AuditActorKind, AuditService, type ListAuditRecordsRequest, type AuditRecordSchema } from '@vietstar/api-client/identity/audit'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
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
import { choose } from '../../../../testing/operations-menu'
import { P } from '../../../core/identity/permissions'
import { auditActionLabel, auditResourceName, auditResourceTypeLabel } from './audit-labels'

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
    resourceName: 'Nguyễn Lan',
    actorId: USER,
    actorName: 'Nguyễn Lan',
    requestId: REQUEST,
    // Midnight of 24 December in Vietnam.
    occurredAt: timestampFromDate(new Date('2026-12-23T17:00:00Z')),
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
  it('names known actions and resource types in Vietnamese and has no name for unknown ones', () => {
    expect(auditActionLabel('identity.login.succeeded')).toBe('Đăng nhập thành công')
    expect(auditActionLabel('identity.role.assigned')).toBe('Gán vai trò')
    expect(auditActionLabel('identity.future.thing')).toBeUndefined()
    expect(auditResourceTypeLabel('identity.permission_grant')).toBe('Quyền cấp trực tiếp')
    expect(auditResourceTypeLabel('identity.future')).toBeUndefined()
  })

  it('names what a record is about, and says so when it is no longer found', () => {
    const of = (resourceType: string, resourceName = '', resourceDetail = '') =>
      auditResourceName({ resourceType, resourceName, resourceDetail })
    expect(of('identity.user', 'Nguyễn Lan')).toBe('Nguyễn Lan')
    expect(of('identity.user')).toBe('Người dùng không còn tồn tại')
    expect(of('identity.role', 'Administrator')).toBe('Quản trị viên')
    expect(of('identity.session', 'Nguyễn Lan')).toBe('Phiên của Nguyễn Lan')
    expect(of('identity.session')).toBe('Phiên đã bị dọn khỏi hệ thống')
    expect(of('identity.role_assignment', 'Nguyễn Lan', 'Thu ngân')).toBe('Thu ngân cho Nguyễn Lan')
    expect(of('identity.permission_grant', 'Nguyễn Lan', P.auditRead)).toBe('Xem nhật ký bảo mật cho Nguyễn Lan')
    expect(of('identity.permission_grant')).toBe('Lần cấp quyền không còn tồn tại')
    // A permission that left the catalogue: its recorded code is not shown.
    expect(of('identity.permission_grant', 'Nguyễn Lan', 'identity.users.everything')).toBe('Quyền không còn trong danh mục cho Nguyễn Lan')
    expect(of('identity.role_assignment', '', 'Thu ngân')).toBe('Thu ngân')
    expect(of('identity.role_assignment')).toBe('Lần gán vai trò không còn tồn tại')
    expect(of('identity.role')).toBe('Vai trò không còn tồn tại')
    expect(of('identity.future')).toBe('')
  })
})

describe('audit page', () => {
  it('shows actions and resources in words, never a recorded code or an identifier', async () => {
    const { table } = await backend()
    const login = rowOf(table, 'Đăng nhập thành công')
    expect(texts(cellOf(login, 2), 'div, a')).toEqual(['Phiên đăng nhập', 'Phiên của Nguyễn Lan (lọc theo đối tượng này)'])
    // A user the server no longer finds.
    expect(hasText(cellOf(rowOf(table, 'Tạo quản trị viên đầu tiên'), 2), 'Người dùng không còn tồn tại')).toBe(true)
    // Unknown action and type.
    const unknown = rowOf(table, 'Hành động khác')
    expect(texts(cellOf(unknown, 2), 'div')).toEqual(['Đối tượng khác'])
    for (const hidden of ['identity.', 'c0ffee', REQUEST, SESSION, USER]) {
      expect(hasText(table, hidden)).toBe(false)
    }
  })

  it('names the actor, or says the user is not found', async () => {
    const { table } = await backend()
    expect(cellOf(rowOf(table, 'Đăng nhập thành công'), 3).textContent.trim()).toBe('Nguyễn Lan')
    expect(hasText(rowOf(table, 'Hành động khác'), 'Không rõ người dùng')).toBe(true)
  })

  it('says when no actor is recorded', async () => {
    const { table } = await backend()
    const bootstrap = rowOf(table, 'Tạo quản trị viên đầu tiên')
    expect(hasText(bootstrap, 'Hệ thống')).toBe(true)
    expect(hasText(bootstrap, 'Không ghi nhận người thực hiện')).toBe(true)
    expect(hasText(rowOf(table, 'Đăng nhập thành công'), 'Hệ thống')).toBe(false)
  })

  it('filters by a resource from its name, and says which one', async () => {
    const { app, table, requests } = await backend()
    await click(app, byText(rowOf(table, 'Đăng nhập thành công'), 'a', 'Phiên của Nguyễn Lan (lọc theo đối tượng này)'))
    await findBy(app, () => {
      expect(requests.at(-1)?.resourceId).toBe(SESSION)
      expect(hasText(app.root, 'Đang xem các bản ghi của một đối tượng: Phiên của Nguyễn Lan.')).toBe(true)
    })
  })

  it('searches by name on the server', async () => {
    const { app, requests } = await backend('/admin/audit?q=lan')
    expect(requests.at(-1)?.search).toBe('lan')
    expect(requests.at(-1)?.resourceId).toBe('')
    // A new search from the box, then none.
    const box = fieldByLabel(app.root, 'Từ khóa')
    await type(app, box, ' Thu ngân ')
    await click(app, byText(app.root, 'button', 'Tìm kiếm'))
    await findBy(app, () => {
      expect(requests.at(-1)?.search).toBe('Thu ngân')
    })
    await click(app, byText(app.root, 'button', 'Xóa bộ lọc'))
    await findBy(app, () => {
      expect(requests.at(-1)?.search).toBe('')
    })
  })

  it('keeps the resource filter when a name is searched within it', async () => {
    const { app, requests } = await backend(`/admin/audit?resourceId=${SESSION}`)
    await type(app, fieldByLabel(app.root, 'Từ khóa'), 'lan')
    await click(app, byText(app.root, 'button', 'Tìm kiếm'))
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({ resourceId: SESSION, search: 'lan' })
    })
  })

  it('combines every filter of the address and orders newest first unless asked otherwise', async () => {
    const { app, requests } = await backend(
      '/admin/audit?q=gan+vai+tro&action=identity.role.assigned&actor=root&who=user&type=identity.role&from=2026-12-01&to=2026-12-20&sort=occurred_at',
    )
    expect(requests.at(-1)).toMatchObject({
      search: 'gan vai tro',
      // The actions whose Vietnamese name has the words, typed without accents.
      searchActions: ['identity.role.assigned'],
      action: 'identity.role.assigned',
      actor: 'root',
      actorKind: AuditActorKind.USER,
      resourceType: 'identity.role',
      fromDate: '2026-12-01',
      toDate: '2026-12-20',
      oldestFirst: true,
      pageSize: 25,
    })
    await choose(app, fieldByLabel(app.root, 'Thực hiện bởi'), 'system')
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({ actorKind: AuditActorKind.SYSTEM, action: 'identity.role.assigned', actor: 'root' })
    })
    await click(app, byText(app.root, 'button', 'Xóa bộ lọc'))
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({
        search: '',
        searchActions: [],
        action: '',
        actor: '',
        actorKind: 0,
        fromDate: '',
        oldestFirst: true,
      })
    })
  })

  it('shows the times in the zone the days are filtered by, and says which', async () => {
    const { app, table } = await backend()
    expect(rowOf(table, 'Đăng nhập thành công').cells.item(0)?.textContent.trim()).toBe('24/12/2026 00:00')
    expect(hasText(app.root, 'theo giờ Việt Nam (UTC+07:00)')).toBe(true)
  })

  it('finds an action by its words and keeps what is typed in the other fields', async () => {
    const { app, requests } = await backend()
    await type(app, fieldByLabel(app.root, 'Từ khóa'), 'lan')
    // Another order leaves the draft alone.
    await click(app, byText(app.root, 'th button', /Thời điểm/))
    await findBy(app, () => {
      expect(requests.at(-1)?.oldestFirst).toBe(true)
    })
    expect(requests.at(-1)?.search).toBe('')
    expect((fieldByLabel(app.root, 'Từ khóa') as HTMLInputElement).value).toBe('lan')

    await type(app, fieldByLabel(app.root, 'Hành động'), 'gan vai tro')
    await click(app, byText(document.body, '[role="option"]', 'Gán vai trò'))
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({ action: 'identity.role.assigned', search: 'lan' })
    })
  })

  it('sends a resource that is no identifier as it is, so the server refuses it instead of listing everything', async () => {
    const long = 'x'.repeat(150)
    const { requests } = await backend(`/admin/audit?resourceId=${long}`)
    expect(requests.map((request) => request.resourceId)).toEqual([long])
  })

  it.each(['0001-01-01', '9999-12-31', '2026-02-29', '0000-05-01'])('asks nothing for the day %s, which has no bounds', async (day) => {
    const requests: ListAuditRecordsRequest[] = []
    const app = await renderApp(`/admin/audit?to=${day}`, (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser([P.auditRead]) })
      router.service(AuditService, {
        listAuditRecords: (request) => {
          requests.push(request)
          return {}
        },
      })
    })
    await findBy(app, () => {
      expect(texts(app.root, '[role="alert"]')).toEqual(['Ngày không hợp lệ. Hãy chọn lại ngày.'])
    })
    expect(requests).toEqual([])
  })

  it('drops filters it does not know', async () => {
    const { requests } = await backend('/admin/audit?action=operations.stock.received&type=x&who=anyone&sort=name')
    expect(requests.at(-1)).toMatchObject({ action: '', resourceType: '', actorKind: AuditActorKind.UNSPECIFIED, oldestFirst: false })
  })
})
