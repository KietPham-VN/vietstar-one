import { Code, ConnectError } from '@connectrpc/connect'
import { LeadSource } from '@vietstar/api-client/catalog'
import { PublicCatalogService, type SubmitLeadRequest } from '@vietstar/api-client/catalog/public'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { byText, click, fieldByLabel, findBy, hasText, PRELOAD_TIMEOUT_MS, preloadApp, renderApp, type } from '../../../testing/render-app'
import { NAME_MAX, NOTE_MAX } from './lead-form'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const FIRST = { version: '2026-12-v1', text: 'Tôi đồng ý để Vietstar liên hệ với tôi qua số điện thoại này.' }
const SECOND = { version: '2027-01-v2', text: 'Lời đồng ý mới: Vietstar lưu số tối đa 3 tháng.' }

function backend(submitted: SubmitLeadRequest[], answer: () => object = () => ({}), consent = () => FIRST, address = '/contact') {
  return renderApp(address, (router) =>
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
  it('keeps what was typed into the server-rendered fields before it started, but no consent to a wording not loaded', async () => {
    // The page as the server sent it, already filled in by a visitor.
    const served = document.createElement('div')
    served.innerHTML =
      '<input id="lead-contact-name"><input id="lead-contact-phone"><textarea id="lead-contact-note"></textarea>' +
      '<input id="lead-contact-website"><input id="lead-contact-consent" type="checkbox">'
    const [name, phone, note, , consent] = [...served.children] as HTMLInputElement[]
    if (!name || !phone || !note || !consent) throw new Error('no served fields')
    name.value = 'An'
    phone.value = '0901 234 567'
    note.value = 'Máy pha'
    consent.checked = true
    document.body.prepend(served)
    const app = await backend([]).finally(() => {
      served.remove()
    })
    await findBy(app, () => {
      expect(hasText(app.root, FIRST.text)).toBe(true)
    })
    const value = (label: string) => (fieldByLabel(app.root, label) as HTMLInputElement).value
    expect([value('Họ tên'), value('Số điện thoại'), value('Nhu cầu của bạn')]).toEqual(['An', '0901 234 567', 'Máy pha'])
    expect((fieldByLabel(app.root, FIRST.text) as HTMLInputElement).checked).toBe(false)
  })

  it('leaves the note empty when the visitor cleared the one the server had written', async () => {
    const served = document.createElement('div')
    served.innerHTML = '<input id="lead-contact-name"><textarea id="lead-contact-note">Tôi quan tâm: Cà phê hạt Vita</textarea>'
    served.querySelector('textarea')?.setRangeText('', 0, 100)
    document.body.prepend(served)
    const app = await backend([], undefined, undefined, '/contact?topic=vita-coffee').finally(() => {
      served.remove()
    })
    await findBy(app, () => {
      expect(hasText(app.root, FIRST.text)).toBe(true)
    })
    expect((fieldByLabel(app.root, 'Nhu cầu của bạn') as HTMLTextAreaElement).value).toBe('')
  })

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
        'Vui lòng nhập họ tên.',
        'Số điện thoại gồm 8–15 chữ số; có thể dùng khoảng trắng và các ký tự + ( ) . -',
        'Vui lòng đánh dấu đồng ý để Vietstar liên hệ với bạn.',
      ]),
    )
    expect(errors).toHaveLength(3)
    expect(fieldByLabel(app.root, 'Số điện thoại').getAttribute('aria-invalid')).toBe('true')
    expect(byText(app.root, '#contact-form .vs-required', FIRST.text)).toBeTruthy()
    expect(submitted).toHaveLength(0)
    // The trap field is out of reach of people and screen readers.
    const trap = app.root.querySelector<HTMLInputElement>('#lead-contact-website')
    expect(trap?.tabIndex).toBe(-1)
    expect(trap?.closest('[aria-hidden="true"]')).not.toBeNull()
  })

  it.each([
    ['Họ tên', NAME_MAX, 'Họ tên tối đa 100 ký tự.'],
    ['Nhu cầu của bạn', NOTE_MAX, 'Nhu cầu tối đa 1000 ký tự.'],
  ])('names the field that is too long: %s', async (label, limit, message) => {
    const app = await backend([])
    await findBy(app, () => byText(app.root, 'button', 'Gửi yêu cầu'))
    await type(app, fieldByLabel(app.root, label), 'x'.repeat(limit + 1))
    await click(app, byText(app.root, 'button', 'Gửi yêu cầu'))
    expect(byText(app.root, '[role="alert"]', message)).toBeTruthy()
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

  it('keeps the fields read-only while a request is on its way, so the reset loses nothing typed', async () => {
    const submitted: SubmitLeadRequest[] = []
    let answer: ((value: object) => void) | undefined
    const app = await backend(submitted, () => new Promise<object>((resolve) => (answer = resolve)))
    await findBy(app, () => fieldByLabel(app.root, FIRST.text))
    await type(app, fieldByLabel(app.root, 'Họ tên'), 'An')
    await type(app, fieldByLabel(app.root, 'Số điện thoại'), '0901234567')
    await click(app, fieldByLabel(app.root, FIRST.text))
    await click(app, byText(app.root, 'button', 'Gửi yêu cầu'))

    await findBy(app, () => {
      expect((fieldByLabel(app.root, 'Số điện thoại') as HTMLInputElement).readOnly).toBe(true)
    })
    expect((fieldByLabel(app.root, 'Nhu cầu của bạn') as HTMLTextAreaElement).readOnly).toBe(true)
    expect((fieldByLabel(app.root, FIRST.text) as HTMLInputElement).disabled).toBe(true)
    answer?.({})
    await findBy(app, () => {
      expect(app.root.querySelector('[role="status"]')).not.toBeNull()
    })
    expect((fieldByLabel(app.root, 'Số điện thoại') as HTMLInputElement).readOnly).toBe(false)
    expect(submitted).toHaveLength(1)
  })

  it('accepts no wording while a new one loads, and drops an acceptance given to an older one', async () => {
    let calls = 0
    let release: () => void = () => undefined
    const app = await renderApp('/contact', (router) =>
      router.service(PublicCatalogService, {
        getSiteContact: () => ({}),
        getLeadConsent: async () => {
          calls += 1
          if (calls === 1) return { consent: FIRST }
          await new Promise<void>((resolve) => (release = resolve))
          return { consent: SECOND }
        },
        submitLead: () => {
          throw new ConnectError('consent changed', Code.FailedPrecondition)
        },
      }),
    )
    await findBy(app, () => fieldByLabel(app.root, FIRST.text))
    await type(app, fieldByLabel(app.root, 'Họ tên'), 'An')
    await type(app, fieldByLabel(app.root, 'Số điện thoại'), '0901234567')
    await click(app, fieldByLabel(app.root, FIRST.text))
    // The refresh is a pending task, so the page is not stable until it ends: look without waiting for that.
    byText(app.root, 'button', 'Gửi yêu cầu').click()

    // The old wording stays on screen while the new one loads, but cannot be accepted or sent.
    await vi.waitFor(() => {
      app.harness.fixture.detectChanges()
      expect(hasText(app.root, 'Nội dung đồng ý vừa được cập nhật')).toBe(true)
      expect(hasText(app.root, 'Đang gửi')).toBe(false)
    })
    expect((fieldByLabel(app.root, FIRST.text) as HTMLInputElement).disabled).toBe(true)
    expect((byText(app.root, 'button', 'Gửi yêu cầu') as HTMLButtonElement).disabled).toBe(true)
    release()
    const box = await findBy(app, () => fieldByLabel(app.root, SECOND.text) as HTMLInputElement)
    await findBy(app, () => {
      expect(box.disabled).toBe(false)
    })
    expect(box.checked).toBe(false)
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
