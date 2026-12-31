import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import { LeadSource } from '@vietstar/api-client/catalog'
import {
  ContactedFilter,
  type EraseLeadRequest,
  type Lead,
  LeadErasureReason,
  LeadSchema,
  LeadService,
  type ListLeadsRequest,
  type UpdateLeadRequest,
  ZaloStatus,
} from '@vietstar/api-client/catalog/leads'
import { of } from 'rxjs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BreakpointObserver } from '@angular/cdk/layout'
import { choose, dialogNamed, renderStaff, rowTexts } from '../../../../testing/operations-menu'
import {
  byText,
  click,
  fieldByLabel,
  findBy,
  gate,
  hasText,
  openHeld,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  tableByCaption,
  texts,
  waiting,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
afterEach(() => {
  vi.restoreAllMocks()
})

/** A screen where the table fits, or a narrow one that stacks the leads. */
function screen(narrow: boolean): void {
  vi.spyOn(BreakpointObserver.prototype, 'observe').mockReturnValue(of({ matches: narrow, breakpoints: {} }))
}
beforeEach(() => {
  screen(false)
})

const COLUMNS = ['Gửi lúc', 'Khách', 'Số điện thoại', 'Nhu cầu', 'Zalo', 'Liên hệ', 'Thông tin thêm']
const zaloOf = (root: ParentNode, name: string) => fieldByLabel(root, `Zalo của ${name}`) as HTMLSelectElement
/** The only link of `scope`: the number, which opens Zalo. */
function phoneLink(scope: ParentNode, phone: string, name: string): HTMLElement {
  expect([...scope.querySelectorAll('a')].map((link) => link.textContent.trim())).toEqual([phone])
  const link = byText(scope, 'a', `${phone}, mở Zalo của ${name} (mở trong thẻ mới)`)
  expect(link.getAttribute('href')).toBe(`https://zalo.me/${phone}`)
  expect([link.getAttribute('target'), link.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer'])
  return link
}
const contactOf = (root: ParentNode, name: string) => fieldByLabel(root, `Đã liên hệ: ${name}`) as HTMLInputElement

function lead(id: string, name: string, overrides: Partial<Lead> = {}): Lead {
  return create(LeadSchema, {
    id,
    name,
    phone: '0901234567',
    note: 'Máy pha hai group',
    source: LeadSource.HOME_PAGE,
    zalo: ZaloStatus.UNCHECKED,
    createdAt: timestampFromDate(new Date('2026-12-20T03:00:00Z')),
    expiresAt: timestampFromDate(new Date('2027-06-21T03:00:00Z')),
    version: 1n,
    ...overrides,
  })
}

describe('leads page', () => {
  it('lists leads with the number as the Zalo link and records the staff member’s marks', async () => {
    const updates: UpdateLeadRequest[] = []
    let rows = [lead('l-1', 'Nguyễn Văn An')]
    const app = await renderStaff('/admin/leads', { global: [P.leadsRead, P.leadsManage] }, (router) =>
      router.service(LeadService, {
        listLeads: () => ({ leads: rows }),
        updateLead: (request) => {
          updates.push(request)
          const updated = lead('l-1', 'Nguyễn Văn An', { zalo: request.zalo, version: request.expectedVersion + 1n })
          rows = [updated]
          return { lead: updated }
        },
      }),
    )
    const table = await findBy(app, () => tableByCaption(app.root, 'Khách để lại số'))
    expect(texts(table, 'thead th')).toEqual(COLUMNS)
    // The scrolling table renders a measurement row first.
    const row = rowTexts(table).find((text) => text.includes('Nguyễn Văn An'))
    expect(row).toContain('Trang chủ | Nguyễn Văn An | 0901234567 | Máy pha hai group | ')
    // Opening Zalo records nothing.
    await click(app, phoneLink(table, '0901234567', 'Nguyễn Văn An'))
    expect(updates).toEqual([])
    expect(zaloOf(app.root, 'Nguyễn Văn An').value).toBe(String(ZaloStatus.UNCHECKED))
    expect(contactOf(app.root, 'Nguyễn Văn An').checked).toBe(false)
    // Erasing needs its own permission.
    expect(app.root.querySelector('button[aria-label^="Xóa thông tin"]')).toBeNull()

    await choose(app, zaloOf(app.root, 'Nguyễn Văn An'), String(ZaloStatus.FOUND))
    expect(updates).toEqual([expect.objectContaining({ id: 'l-1', expectedVersion: 1n, zalo: ZaloStatus.FOUND, contacted: false })])
    await findBy(app, () => {
      expect(zaloOf(app.root, 'Nguyễn Văn An').value).toBe(String(ZaloStatus.FOUND))
      expect(zaloOf(app.root, 'Nguyễn Văn An').disabled).toBe(false)
    })

    // Marking contacted keeps the Zalo result, which can go back to not checked.
    await click(app, contactOf(app.root, 'Nguyễn Văn An'))
    expect(updates[1]).toEqual(expect.objectContaining({ zalo: ZaloStatus.FOUND, contacted: true, expectedVersion: 2n }))
    await choose(app, zaloOf(app.root, 'Nguyễn Văn An'), String(ZaloStatus.UNCHECKED))
    expect(updates[2]).toEqual(expect.objectContaining({ zalo: ZaloStatus.UNCHECKED, expectedVersion: 3n }))
  })

  it('sends the version an update returned, even before the list reloads', async () => {
    const updates: UpdateLeadRequest[] = []
    // The list keeps answering with the first version, as a reload still on its way would.
    const stale = [lead('l-1', 'Lê Cường')]
    const app = await renderStaff('/admin/leads', { global: [P.leadsRead, P.leadsManage] }, (router) =>
      router.service(LeadService, {
        listLeads: () => ({ leads: stale }),
        updateLead: (request) => {
          updates.push(request)
          return { lead: lead('l-1', 'Lê Cường', { zalo: request.zalo, version: request.expectedVersion + 1n }) }
        },
      }),
    )
    await findBy(app, () => zaloOf(app.root, 'Lê Cường'))
    await choose(app, zaloOf(app.root, 'Lê Cường'), String(ZaloStatus.FOUND))
    await findBy(app, () => {
      expect(zaloOf(app.root, 'Lê Cường').value).toBe(String(ZaloStatus.FOUND))
    })
    await click(app, contactOf(app.root, 'Lê Cường'))
    expect(updates.map((request) => request.expectedVersion)).toEqual([1n, 2n])
  })

  it('filters on the server through the address bar', async () => {
    const requests: ListLeadsRequest[] = []
    const app = await renderStaff('/admin/leads?zalo=not_found&contacted=no', { global: [P.leadsRead] }, (router) =>
      router.service(LeadService, {
        listLeads: (request) => {
          requests.push(request)
          return { leads: [] }
        },
      }),
    )
    await findBy(app, () => {
      expect(hasText(app.root, 'Không có yêu cầu phù hợp với bộ lọc')).toBe(true)
    })
    expect(requests[0]).toMatchObject({ zalo: ZaloStatus.NOT_FOUND, contacted: ContactedFilter.NOT_CONTACTED, pageSize: 25 })
  })

  it('shows readers the marks without any control', async () => {
    const app = await renderStaff('/admin/leads', { global: [P.leadsRead] }, (router) =>
      router.service(LeadService, { listLeads: () => ({ leads: [lead('l-1', 'Vũ Hà', { zalo: ZaloStatus.NOT_FOUND })] }) }),
    )
    const table = await findBy(app, () => tableByCaption(app.root, 'Khách để lại số'))
    expect(table.querySelector('select, input')).toBeNull()
    expect(rowTexts(table).join()).toContain('Không tìm thấy | Chưa liên hệ')
  })

  it('stacks the leads on a narrow screen and opens a long note', async () => {
    screen(true)
    // Two lines hide a part of every note; jsdom has no layout.
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(60)
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(40)
    const note = 'Cần tư vấn máy pha hai group cho quán mới mở ở Quận 1, kèm máy xay và bộ lọc nước.'
    const app = await renderStaff('/admin/leads', { global: [P.leadsRead, P.leadsManage] }, (router) =>
      router.service(LeadService, { listLeads: () => ({ leads: [lead('l-1', 'Vũ Hà', { note }), lead('l-2', 'Đỗ Minh', { note: '' })] }) }),
    )
    const cards = await findBy(app, () => byText(app.root, '#main ul', 'Khách để lại số'))
    expect(cards.children).toHaveLength(2)
    for (const [index, name] of ['Vũ Hà', 'Đỗ Minh'].entries()) {
      const card = cards.children[index]
      if (!card) throw new Error('no such card')
      phoneLink(card, '0901234567', name)
    }
    const more = byText(cards, 'button', 'Xem thêm nhu cầu của Vũ Hà')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await click(app, more)
    expect(byText(cards, 'button', 'Thu gọn nhu cầu của Vũ Hà').getAttribute('aria-expanded')).toBe('true')
    expect(hasText(cards, 'Không ghi nhu cầu')).toBe(true)
    expect(hasText(cards, 'Tự động xóa lúc')).toBe(true)
  })

  it('waits in the layout the leads take, table or cards, with the filters in use', async () => {
    const held = gate()
    let failing = true
    let asked = 0
    const app = await renderStaff('/dashboard', { global: [P.leadsRead] }, (router) =>
      router.service(LeadService, {
        listLeads: async () => {
          asked += 1
          await held.promise
          if (failing) throw new ConnectError('internal', Code.Internal)
          return { leads: [lead('l-1', 'Vũ Hà')] }
        },
      }),
    )
    await openHeld(app, '/admin/leads', waiting(app))
    const filter = fieldByLabel(app.root, 'Zalo') as HTMLSelectElement
    expect(filter.disabled).toBe(false)
    const headers = texts(app.root, 'vs-loading-frame thead th')
    expect(headers).toEqual(COLUMNS)
    held.open()
    const retry = await findBy(app, () => byText(app.root, 'button', 'Thử lại'))
    expect(hasText(app.root, 'Chưa có khách nào để lại số')).toBe(false)
    failing = false
    await click(app, retry)
    const table = await findBy(app, () => tableByCaption(app.root, 'Khách để lại số'))
    expect(texts(table, 'thead th')).toEqual(headers)
    expect(fieldByLabel(app.root, 'Zalo')).toBe(filter)
    expect(asked).toBe(2)
  })

  it('waits as cards on a narrow screen', async () => {
    screen(true)
    const held = gate()
    const app = await renderStaff('/dashboard', { global: [P.leadsRead] }, (router) =>
      router.service(LeadService, {
        listLeads: async () => {
          await held.promise
          return { leads: [] }
        },
      }),
    )
    await openHeld(app, '/admin/leads', waiting(app))
    expect(app.root.querySelector('vs-loading-frame table')).toBeNull()
    expect(app.root.querySelectorAll('vs-loading-frame [data-placeholder="lead"]').length).toBeGreaterThan(0)
    held.open()
    await findBy(app, () => {
      expect(hasText(app.root, 'Chưa có khách nào để lại số')).toBe(true)
    })
  })

  it('erases a lead with a chosen reason after confirmation', async () => {
    const erased: EraseLeadRequest[] = []
    let rows = [lead('l-1', 'Trần Bình', { version: 3n })]
    const app = await renderStaff('/admin/leads', { global: [P.leadsRead, P.leadsDelete] }, (router) =>
      router.service(LeadService, {
        listLeads: () => ({ leads: rows }),
        eraseLead: (request) => {
          erased.push(request)
          rows = []
          return {}
        },
      }),
    )
    await findBy(app, () => tableByCaption(app.root, 'Khách để lại số'))
    await click(app, byText(app.root, 'button', 'Xóa thông tin của Trần Bình'))
    const dialog = await dialogNamed(app, 'Xóa thông tin khách?', 'alertdialog')
    const reason = dialog.querySelector('select')
    if (!reason) throw new Error('the dialog has no reason select')
    await choose(app, reason, String(LeadErasureReason.CONSENT_WITHDRAWN))
    await click(app, byText(dialog, 'button', 'Xóa'))

    expect(erased).toEqual([expect.objectContaining({ id: 'l-1', expectedVersion: 3n, reason: LeadErasureReason.CONSENT_WITHDRAWN })])
    await findBy(app, () => {
      expect(hasText(app.root, 'Chưa có khách nào để lại số')).toBe(true)
    })
  })

  it('explains a lead that expired or was erased elsewhere', async () => {
    const app = await renderStaff('/admin/leads', { global: [P.leadsRead, P.leadsManage] }, (router) =>
      router.service(LeadService, {
        listLeads: () => ({ leads: [lead('l-1', 'An')] }),
        updateLead: () => {
          throw new ConnectError('not found', Code.NotFound)
        },
      }),
    )
    await findBy(app, () => tableByCaption(app.root, 'Khách để lại số'))
    await choose(app, zaloOf(app.root, 'An'), String(ZaloStatus.NOT_FOUND))
    await findBy(app, () => {
      expect(hasText(app.root, 'Thông tin này đã bị xóa hoặc đã hết thời hạn lưu.')).toBe(true)
      // The field still shows what is recorded, and nothing says it was saved.
      expect(zaloOf(app.root, 'An').value).toBe(String(ZaloStatus.UNCHECKED))
      expect(hasText(app.root, 'Đã lưu')).toBe(false)
    })
  })

  /** A page of leads whose updates answer when the test lets them. */
  async function heldUpdates(path = '/admin/leads') {
    const leads = new Map(['A', 'B'].map((name) => [`l-${name}`, lead(`l-${name}`, name)]))
    const held = { 'l-A': gate(), 'l-B': gate() } as Record<string, ReturnType<typeof gate>>
    const updates: UpdateLeadRequest[] = []
    const erased: string[] = []
    const failures = new Map<string, ConnectError>()
    const app = await renderStaff(path, { global: [P.leadsRead, P.leadsManage, P.leadsDelete] }, (router) =>
      router.service(LeadService, {
        listLeads: () => ({ leads: [...leads.values()] }),
        updateLead: async (request) => {
          updates.push(request)
          await held[request.id]?.promise
          const failure = failures.get(request.id)
          if (failure) throw failure
          const saved = lead(request.id, request.id.slice(2), {
            zalo: request.zalo,
            contactedAt: request.contacted ? timestampFromDate(new Date('2026-12-21T03:00:00Z')) : undefined,
            version: request.expectedVersion + 1n,
          })
          leads.set(request.id, saved)
          return { lead: saved }
        },
        eraseLead: (request) => {
          erased.push(request.id)
          return {}
        },
      }),
    )
    await findBy(app, () => zaloOf(app.root, 'A'))
    return { app, held, updates, failures, leads, erased }
  }
  const eraseOf = (root: ParentNode, name: string) => byText(root, 'button', `Xóa thông tin của ${name}`) as HTMLButtonElement

  it('saves two leads at once, each blocking only itself, whichever answers first', async () => {
    const { app, held, updates } = await heldUpdates()
    await choose(app, zaloOf(app.root, 'A'), String(ZaloStatus.FOUND))
    expect([zaloOf(app.root, 'A').disabled, contactOf(app.root, 'A').disabled, eraseOf(app.root, 'A').disabled]).toEqual([true, true, true])
    expect([zaloOf(app.root, 'B').disabled, contactOf(app.root, 'B').disabled, eraseOf(app.root, 'B').disabled]).toEqual([
      false,
      false,
      false,
    ])
    expect(hasText(app.root, 'Đang lưu thông tin của A…')).toBe(true)
    // A second change of the same lead is not sent, even past the disabled control.
    zaloOf(app.root, 'A').value = String(ZaloStatus.NOT_FOUND)
    zaloOf(app.root, 'A').dispatchEvent(new Event('change'))
    await click(app, contactOf(app.root, 'B'))
    expect(updates.map(({ id }) => id)).toEqual(['l-A', 'l-B'])

    // B answers first; A stays busy, and the list reloaded meanwhile does not undo either.
    held['l-B']?.open()
    await findBy(app, () => {
      expect([contactOf(app.root, 'B').disabled, contactOf(app.root, 'B').checked]).toEqual([false, true])
    })
    expect(zaloOf(app.root, 'A').disabled).toBe(true)
    held['l-A']?.open()
    await findBy(app, () => {
      expect([zaloOf(app.root, 'A').disabled, zaloOf(app.root, 'A').value]).toEqual([false, String(ZaloStatus.FOUND)])
    })
    // Each change kept the lead's other mark.
    expect(contactOf(app.root, 'A').checked).toBe(false)
    expect(contactOf(app.root, 'B').checked).toBe(true)
    expect(zaloOf(app.root, 'B').value).toBe(String(ZaloStatus.UNCHECKED))
    expect(updates.map((request) => request.expectedVersion)).toEqual([1n, 1n])
  })

  it('says which lead was not saved, while the other is, until it is tried again', async () => {
    const { app, held, failures, leads } = await heldUpdates()
    failures.set('l-A', new ConnectError('changed', Code.Aborted))
    await choose(app, zaloOf(app.root, 'A'), String(ZaloStatus.FOUND))
    await choose(app, zaloOf(app.root, 'B'), String(ZaloStatus.FOUND))
    // Someone else changed A meanwhile.
    leads.set('l-A', lead('l-A', 'A', { zalo: ZaloStatus.NOT_FOUND, version: 5n }))
    held['l-A']?.open()
    held['l-B']?.open()
    await findBy(app, () => {
      expect(hasText(app.root, 'Chưa lưu được thông tin của A')).toBe(true)
      expect(hasText(app.root, 'Chưa lưu được thông tin của B')).toBe(false)
      expect([zaloOf(app.root, 'A').value, zaloOf(app.root, 'B').value]).toEqual([String(ZaloStatus.NOT_FOUND), String(ZaloStatus.FOUND)])
    })
    failures.clear()
    await choose(app, zaloOf(app.root, 'A'), String(ZaloStatus.FOUND))
    await findBy(app, () => {
      expect(zaloOf(app.root, 'A').value).toBe(String(ZaloStatus.FOUND))
      expect(hasText(app.root, 'Chưa lưu được')).toBe(false)
    })
  })

  it('erases one lead while another is saved, and does not show it again from an older answer', async () => {
    const { app, held, erased } = await heldUpdates()
    await choose(app, zaloOf(app.root, 'B'), String(ZaloStatus.FOUND))
    await click(app, eraseOf(app.root, 'A'))
    await click(app, byText(await dialogNamed(app, 'Xóa thông tin khách?', 'alertdialog'), 'button', 'Xóa'))
    // The fake list still has A, as an answer from before the erasure would.
    await findBy(app, () => {
      expect(app.root.querySelector('[aria-label="Zalo của A"]')).toBeNull()
    })
    held['l-B']?.open()
    await findBy(app, () => {
      expect(zaloOf(app.root, 'B').disabled).toBe(false)
    })
    expect(app.root.querySelector('[aria-label="Zalo của A"]')).toBeNull()
    expect(erased).toEqual(['l-A'])
  })

  it('erases with the current version after someone else changed the lead', async () => {
    const versions: bigint[] = []
    let current = lead('l-1', 'An', { version: 3n })
    const app = await renderStaff('/admin/leads', { global: [P.leadsRead, P.leadsDelete] }, (router) =>
      router.service(LeadService, {
        listLeads: () => ({ leads: [current] }),
        eraseLead: ({ expectedVersion }) => {
          versions.push(expectedVersion)
          current = lead('l-1', 'An', { version: 4n })
          if (expectedVersion !== 4n) throw new ConnectError('changed', Code.Aborted)
          return {}
        },
      }),
    )
    await click(app, await findBy(app, () => eraseOf(app.root, 'An')))
    const dialog = await dialogNamed(app, 'Xóa thông tin khách?', 'alertdialog')
    await click(app, byText(dialog, 'button', 'Xóa'))
    await findBy(app, () => {
      expect(dialog.querySelector('[role="alert"]')).not.toBeNull()
    })
    await click(app, byText(dialog, 'button', 'Xóa'))
    expect(versions).toEqual([3n, 4n])
  })

  it('drops the failure of a lead that left the list with the next change', async () => {
    const { app, held, failures, leads } = await heldUpdates()
    failures.set('l-A', new ConnectError('gone', Code.NotFound))
    leads.delete('l-A')
    held['l-A']?.open()
    held['l-B']?.open()
    await choose(app, zaloOf(app.root, 'A'), String(ZaloStatus.FOUND))
    await findBy(app, () => {
      expect(hasText(app.root, 'Chưa lưu được thông tin của A')).toBe(true)
      expect(app.root.querySelector('[aria-label="Zalo của A"]')).toBeNull()
    })
    await choose(app, zaloOf(app.root, 'B'), String(ZaloStatus.FOUND))
    expect(hasText(app.root, 'Chưa lưu được')).toBe(false)
  })

  it('stays on the second page, with its filter, after a mark', async () => {
    const requests: ListLeadsRequest[] = []
    const first = lead('l-1', 'Một')
    let second = lead('l-2', 'Hai')
    const app = await renderStaff('/admin/leads?zalo=unchecked', { global: [P.leadsRead, P.leadsManage] }, (router) =>
      router.service(LeadService, {
        listLeads: (request) => {
          requests.push(request)
          return request.pageToken ? { leads: [second] } : { leads: [first], nextPageToken: 'two' }
        },
        updateLead: (request) => {
          second = lead('l-2', 'Hai', {
            contactedAt: timestampFromDate(new Date('2026-12-21T03:00:00Z')),
            version: request.expectedVersion + 1n,
          })
          return { lead: second }
        },
      }),
    )
    await click(app, await findBy(app, () => byText(app.root, 'nav button', 'Sau')))
    await click(app, await findBy(app, () => contactOf(app.root, 'Hai')))
    await findBy(app, () => {
      expect(requests.map(({ pageToken }) => pageToken)).toEqual(['', 'two', '', 'two'])
    })
    await app.stable()
    expect(contactOf(app.root, 'Hai').checked).toBe(true)
    expect(hasText(app.root, 'Trang 2')).toBe(true)
    expect(new Set(requests.map(({ zalo }) => zalo))).toEqual(new Set([ZaloStatus.UNCHECKED]))
  })

  it.each([false, true])('opens the number of its own row after a filter and another page (cards: %s)', async (narrow) => {
    screen(narrow)
    // Customers of one name: only the number tells them apart.
    const answers: Record<string, [string, string]> = {
      '': ['0900000001', '0900000002'],
      two: ['0900000003', '0900000004'],
      filtered: ['0900000002', '0900000005'],
      'filtered-two': ['0900000006', '0900000007'],
    }
    const app = await renderStaff('/admin/leads', { global: [P.leadsRead] }, (router) =>
      router.service(LeadService, {
        listLeads: ({ contacted, pageToken }) => {
          const page = [contacted === ContactedFilter.UNSPECIFIED ? '' : 'filtered', pageToken].filter(Boolean).join('-')
          const numbers = answers[page] ?? []
          return { leads: numbers.map((phone) => lead(`l-${phone}`, 'Trần Bình', { phone })), nextPageToken: pageToken ? '' : 'two' }
        },
      }),
    )
    const shows = (page: string) =>
      findBy(app, () => {
        const rows = [...app.root.querySelectorAll(narrow ? '[aria-label="Khách để lại số"] > li' : 'tbody tr')].filter((row) =>
          row.textContent.includes('Trần Bình'),
        )
        expect(rows).toHaveLength(2)
        for (const [index, row] of rows.entries()) phoneLink(row, answers[page]?.[index] ?? '', 'Trần Bình')
      })
    await shows('')
    await click(app, byText(app.root, 'nav button', 'Sau'))
    await shows('two')
    await choose(app, fieldByLabel(app.root, 'Liên hệ'), 'no')
    await shows('filtered')
    await click(app, byText(app.root, 'nav button', 'Sau'))
    await shows('filtered-two')
  })

  it('shows the permission-denied state without the read permission', async () => {
    const app = await renderStaff('/admin/leads', { global: [P.leadsManage] }, () => undefined)
    await findBy(app, () => {
      expect(hasText(app.root, 'Không có quyền truy cập')).toBe(true)
    })
  })
})
