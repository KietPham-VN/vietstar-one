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
import { beforeAll, describe, expect, it } from 'vitest'
import { choose, dialogNamed, renderStaff, rowTexts } from '../../../../testing/operations-menu'
import { byText, click, findBy, hasText, PRELOAD_TIMEOUT_MS, preloadApp, tableByCaption } from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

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
  it('lists leads with a Zalo link and records the staff member’s marks', async () => {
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
    // The scrolling table renders a measurement row first.
    const row = rowTexts(table).find((text) => text.includes('Nguyễn Văn An'))
    expect(row).toContain('Trang chủ')
    expect(row).toContain('Máy pha hai group')
    const zalo = byText(app.root, 'a', 'Mở Zalo của Nguyễn Văn An (mở trong thẻ mới)')
    expect(zalo.getAttribute('href')).toBe('https://zalo.me/0901234567')
    expect(zalo.getAttribute('target')).toBe('_blank')
    expect(zalo.getAttribute('rel')).toBe('noopener noreferrer')
    // Erasing needs its own permission.
    expect(app.root.querySelector('button[aria-label^="Xóa thông tin"]')).toBeNull()

    await click(app, byText(app.root, 'button', 'Có Zalo: Nguyễn Văn An'))
    expect(updates).toEqual([expect.objectContaining({ id: 'l-1', expectedVersion: 1n, zalo: ZaloStatus.FOUND, contacted: false })])
    await findBy(app, () => {
      expect(byText(app.root, 'button', 'Có Zalo: Nguyễn Văn An').getAttribute('aria-pressed')).toBe('true')
    })

    // Pressing the current mark again clears it; marking contacted keeps the Zalo mark.
    await click(app, byText(app.root, 'button', 'Đánh dấu đã liên hệ: Nguyễn Văn An'))
    expect(updates[1]).toEqual(expect.objectContaining({ zalo: ZaloStatus.FOUND, contacted: true, expectedVersion: 2n }))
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
    await findBy(app, () => byText(app.root, 'button', 'Có Zalo: Lê Cường'))
    await click(app, byText(app.root, 'button', 'Có Zalo: Lê Cường'))
    await findBy(app, () => {
      expect(byText(app.root, 'button', 'Có Zalo: Lê Cường').getAttribute('aria-pressed')).toBe('true')
    })
    await click(app, byText(app.root, 'button', 'Đánh dấu đã liên hệ: Lê Cường'))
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
    // Readers see no marking buttons.
    expect(app.root.querySelector('button[aria-pressed]')).toBeNull()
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
    await click(app, byText(app.root, 'button', 'Không có Zalo: An'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Thông tin này đã bị xóa hoặc đã hết thời hạn lưu.')).toBe(true)
    })
  })

  it('shows the permission-denied state without the read permission', async () => {
    const app = await renderStaff('/admin/leads', { global: [P.leadsManage] }, () => undefined)
    await findBy(app, () => {
      expect(hasText(app.root, 'Không có quyền truy cập')).toBe(true)
    })
  })
})
