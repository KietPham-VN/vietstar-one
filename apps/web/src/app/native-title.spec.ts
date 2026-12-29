import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { afterEach, describe, expect, it } from 'vitest'
import { ProductShelf } from './features/site/product-shelf'
import { ConfirmDialog } from './shared/ui/confirm-dialog'
import { Dialog } from './shared/ui/dialog'
import { PageHeader, Panel } from './shared/ui/page-header'
import { EmptyState, ErrorState } from './shared/ui/states'

/*
 * A heading given as `title="…"` is an input, but Angular also writes a literal one on the element, where the browser
 * shows it as a hint over everything inside (#142). `[role="tooltip"]` finds no such hint: these tests read the
 * attribute itself, on the component and on what encloses its content.
 */
const HOSTS = ['vs-page-header', 'vs-panel', 'vs-empty-state', 'vs-error-state', 'vs-dialog', 'vs-confirm-dialog', 'vs-product-shelf']

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog, Dialog, EmptyState, ErrorState, PageHeader, Panel, ProductShelf],
  template: `
    <section id="literal">
      <vs-page-header title="Đầu trang" />
      <vs-panel title="Quyền hiệu lực"><p data-row>Xem khách để lại số trên website</p></vs-panel>
      <vs-empty-state title="Chưa có gì" />
      <vs-error-state title="Không tải được" [error]="failure" />
      <vs-dialog title="Hộp thoại" [open]="open()"><p data-row>Trong hộp thoại</p></vs-dialog>
      <vs-confirm-dialog title="Xác nhận" description="Mô tả" confirmLabel="Đồng ý" [open]="false" />
      <vs-product-shelf title="Kệ" description="Mô tả" headingId="shelf-literal" [products]="[]" [pending]="true" />
    </section>
    <section id="bound">
      <vs-page-header [title]="heading()" />
      <vs-panel [title]="heading()"><p data-row>Quản lý ảnh sản phẩm</p></vs-panel>
      <vs-empty-state [title]="heading()" />
      <vs-error-state [title]="heading()" [error]="failure" />
      <vs-dialog [title]="heading()" [open]="false" />
      <vs-confirm-dialog description="Mô tả" confirmLabel="Đồng ý" [title]="heading()" [open]="false" />
      <vs-product-shelf description="Mô tả" headingId="shelf-bound" [title]="heading()" [products]="[]" [pending]="true" />
    </section>
  `,
})
class Headings {
  readonly heading = signal('Lần đầu')
  readonly open = signal(true)
  readonly failure = new Error('synthetic')
}

/** The native hint the browser would show over `element`: the nearest one around it. */
function nativeHint(element: Element): string | null {
  return element.closest('[title]')?.getAttribute('title') ?? null
}

async function render() {
  TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection(), provideRouter([])] })
  const fixture = TestBed.createComponent(Headings)
  await fixture.whenStable()
  return { fixture, root: fixture.nativeElement as HTMLElement }
}

const texts = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)].map((element) => element.textContent.trim())

describe('components with a heading', () => {
  afterEach(() => {
    TestBed.resetTestingModule()
  })

  it.each(['literal', 'bound'])('show a %s heading and give the browser no hint', async (kind) => {
    const { root } = await render()
    const section = root.querySelector(`#${kind}`)
    if (!section) throw new Error(`no section ${kind}`)

    for (const host of HOSTS) expect(section.querySelector(host)?.hasAttribute('title'), host).toBe(false)
    expect(section.querySelectorAll('[title]')).toHaveLength(0)
    for (const row of section.querySelectorAll('[data-row]')) expect(nativeHint(row)).toBeNull()
  })

  it('keep their headings, and follow a bound one', async () => {
    const { fixture, root } = await render()
    expect(texts(root, '#literal h1, #literal h2, #literal .text-headline-sm')).toEqual([
      'Đầu trang',
      'Quyền hiệu lực',
      'Chưa có gì',
      'Không tải được',
      'Kệ',
    ])

    fixture.componentInstance.heading.set('Lần sau')
    await fixture.whenStable()

    expect(texts(root, '#bound h1, #bound h2')).toEqual(['Lần sau', 'Lần sau', 'Lần sau'])
    expect(root.querySelectorAll('[title]')).toHaveLength(0)
  })

  it('name an open dialog by its heading, without a hint inside it', async () => {
    await render()
    const dialog = document.querySelector('[role="dialog"]')
    const heading = document.getElementById(dialog?.getAttribute('aria-labelledby') ?? '')
    expect(heading?.textContent).toBe('Hộp thoại')
    expect(dialog?.querySelector('[title]')).toBeNull()
    expect(nativeHint(dialog?.querySelector('[data-row]') ?? document.body)).toBeNull()
  })
})
