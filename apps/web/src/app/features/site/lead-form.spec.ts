import { Code, ConnectError } from '@connectrpc/connect'
import { LeadSource } from '@vietstar/api-client/catalog'
import { PublicCatalogService, type SubmitLeadRequest } from '@vietstar/api-client/catalog/public'
import { beforeAll, describe, expect, it } from 'vitest'
import { byText, click, fieldByLabel, findBy, hasText, PRELOAD_TIMEOUT_MS, preloadApp, renderApp, type } from '../../../testing/render-app'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const FIRST = { version: '2026-12-v1', text: 'Tôi đồng ý để Vietstar liên hệ với tôi qua số điện thoại này.' }
const SECOND = { version: '2027-01-v2', text: 'Lời đồng ý mới: Vietstar lưu số tối đa 3 tháng.' }

function backend(submitted: SubmitLeadRequest[], answer: () => object = () => ({}), consent = () => FIRST) {
  return renderApp('/contact', (router) =>
    router.service(PublicCatalogService, {
      getSiteContact: () => ({}),
      getLeadConsent: () => ({ consent: consent() }),
      submitLead: (request) => {
        submitted.push(request)
        return answer()
      },
    }),
  )
}

describe('lead form', () => {
  it('sends the visitor’s request with the consent version and the page it came from', async () => {
    const submitted: SubmitLeadRequest[] = []
    const app = await backend(submitted)
    await findBy(app, () => {
      expect(hasText(app.root, FIRST.text)).toBe(true)
    })

    await type(app, fieldByLabel(app.root, 'Họ tên'), '  Nguyễn Văn An ')
    await type(app, fieldByLabel(app.root, 'Số điện thoại'), '0901 234 567')
    await type(app, fieldByLabel(app.root, 'Nhu cầu của bạn'), 'Máy pha hai group')
    await click(app, fieldByLabel(app.root, FIRST.text))
    await click(app, byText(app.root, 'button', 'Gửi yêu cầu'))

    await findBy(app, () => {
      expect(app.root.querySelector('[role="status"]')?.textContent).toContain('Vietstar đã nhận yêu cầu')
    })
    expect(submitted).toHaveLength(1)
    expect(submitted[0]).toMatchObject({
      name: 'Nguyễn Văn An',
      phone: '0901 234 567',
      note: 'Máy pha hai group',
      source: LeadSource.CONTACT_PAGE,
      consentVersion: FIRST.version,
      consent: true,
      website: '',
    })
    // The form is cleared for the next visitor.
    expect((fieldByLabel(app.root, 'Họ tên') as HTMLInputElement).value).toBe('')
    expect((fieldByLabel(app.root, FIRST.text) as HTMLInputElement).checked).toBe(false)
  })

  it('explains missing fields and consent without sending anything', async () => {
    const submitted: SubmitLeadRequest[] = []
    const app = await backend(submitted)
    await findBy(app, () => byText(app.root, 'button', 'Gửi yêu cầu'))
    await type(app, fieldByLabel(app.root, 'Số điện thoại'), '0901')
    await click(app, byText(app.root, 'button', 'Gửi yêu cầu'))

    const errors = [...app.root.querySelectorAll('[role="alert"]')].map((element) => element.textContent.trim())
    expect(errors).toEqual(
      expect.arrayContaining([
        'Vui lòng nhập trường này.',
        'Nhập 8–15 chữ số; có thể dùng khoảng trắng và các ký tự + ( ) . -',
        'Vui lòng đánh dấu đồng ý để Vietstar liên hệ với bạn.',
      ]),
    )
    expect(fieldByLabel(app.root, 'Số điện thoại').getAttribute('aria-invalid')).toBe('true')
    expect(submitted).toHaveLength(0)
    // The trap field is out of reach of people and screen readers.
    const trap = app.root.querySelector<HTMLInputElement>('#lead-contact-website')
    expect(trap?.tabIndex).toBe(-1)
    expect(trap?.closest('[aria-hidden="true"]')).not.toBeNull()
  })

  it('shows the new consent wording and asks again when it changed meanwhile', async () => {
    const submitted: SubmitLeadRequest[] = []
    let current = FIRST
    const app = await backend(
      submitted,
      () => {
        if (submitted.at(-1)?.consentVersion !== current.version) throw new ConnectError('consent changed', Code.FailedPrecondition)
        return {}
      },
      () => current,
    )
    await findBy(app, () => fieldByLabel(app.root, FIRST.text))
    await type(app, fieldByLabel(app.root, 'Họ tên'), 'An')
    await type(app, fieldByLabel(app.root, 'Số điện thoại'), '0901234567')
    await click(app, fieldByLabel(app.root, FIRST.text))
    current = SECOND
    await click(app, byText(app.root, 'button', 'Gửi yêu cầu'))

    const box = await findBy(app, () => fieldByLabel(app.root, SECOND.text) as HTMLInputElement)
    expect(box.checked).toBe(false)
    expect(hasText(app.root, 'Nội dung đồng ý vừa được cập nhật')).toBe(true)
    // The visitor's other answers are kept.
    expect((fieldByLabel(app.root, 'Họ tên') as HTMLInputElement).value).toBe('An')

    await click(app, box)
    await click(app, byText(app.root, 'button', 'Gửi yêu cầu'))
    await findBy(app, () => {
      expect(app.root.querySelector('[role="status"]')).not.toBeNull()
    })
    expect(submitted.map((request) => request.consentVersion)).toEqual([FIRST.version, SECOND.version])
  })

  it('tells the visitor to call when too many requests arrive', async () => {
    const app = await backend([], () => {
      throw new ConnectError('busy', Code.ResourceExhausted)
    })
    await findBy(app, () => fieldByLabel(app.root, FIRST.text))
    await type(app, fieldByLabel(app.root, 'Họ tên'), 'An')
    await type(app, fieldByLabel(app.root, 'Số điện thoại'), '0901234567')
    await click(app, fieldByLabel(app.root, FIRST.text))
    await click(app, byText(app.root, 'button', 'Gửi yêu cầu'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Vietstar đang nhận quá nhiều yêu cầu')).toBe(true)
    })
    expect(app.root.querySelector('[role="status"]')).toBeNull()
  })
})
