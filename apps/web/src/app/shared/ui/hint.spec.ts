import { ChangeDetectionStrategy, Component, provideZonelessChangeDetection, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Dialog } from './dialog'
import { Hint } from './hint'

/** jsdom has neither layout nor element sizes: a test says how wide a text is, when its box changes and what is on screen. */
const LONG = 'Cà phê sữa đá Sài Gòn đặc biệt cỡ lớn'
const resizes = new Map<Element, () => void>()
const moves = new Set<(entries: readonly { isIntersecting: boolean }[]) => void>()

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, Hint],
  template: `
    @if (present()) {
      <button id="icon" type="button" vsHint [attr.aria-label]="label()" (click)="presses.set(presses() + 1)"></button>
    }
    <button id="next" type="button" vsHint aria-label="Xóa ảnh 2"></button>
    <a id="cut" href="#cut" vsHint>{{ name() }}</a>
    <span id="plain" vsHint>{{ name() }}</span>
    <label id="box" [vsHint]="present() ? 'Xem tài khoản người dùng' : ''"><input type="checkbox" /> Xem</label>
    <a id="item" href="#item" vsHint vsHintBeside><svg aria-hidden="true"></svg><span id="label" class="truncate">{{ name() }}</span></a>
    <vs-dialog title="Hộp thoại" [open]="open()" (closed)="open.set(false)">
      <button id="inside" type="button" vsHint aria-label="Bỏ dòng 1"></button>
    </vs-dialog>
  `,
})
class Page {
  readonly present = signal(true)
  readonly label = signal('Thu gọn thanh điều hướng')
  readonly name = signal(LONG)
  readonly presses = signal(0)
  readonly open = signal(false)
}

const hint = () => document.querySelector('vs-hint-panel')?.textContent.trim() ?? null
const byId = (id: string) => {
  const element = document.getElementById(id)
  if (!element) throw new Error(`no #${id}`)
  return element
}
/** jsdom has no PointerEvent constructor options for the type of pointer. */
const pointer = (target: EventTarget, type: string, pointerType = 'mouse') => {
  target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), { pointerType }))
}
const width = (id: string, content: number, box: number) => {
  Object.defineProperties(byId(id), {
    scrollWidth: { configurable: true, value: content },
    clientWidth: { configurable: true, value: box },
  })
}
/** The box of `id` changes, with no other sign from its element: only who observes that element hears of it. */
const resize = (id: string, content: number, box: number) => {
  width(id, content, box)
  resizes.get(byId(id))?.()
}
const move = (isIntersecting: boolean) => {
  for (const moved of [...moves]) moved([{ isIntersecting }])
}
const press = (key: string) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))

describe('vsHint', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<Page>>

  /** Lets the timers and the rendering of `ms` pass. */
  const pass = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms)
    fixture.detectChanges()
  }
  const hover = async (id: string) => {
    pointer(byId(id), 'pointerenter')
    await pass(400)
  }
  /** What the keyboard does; jsdom has no notion of it. */
  const tabTo = async (id: string) => {
    const element = byId(id)
    vi.spyOn(element, 'matches').mockReturnValue(true)
    element.focus()
    await pass()
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly changed: () => void) {}
        observe = (target: Element) => resizes.set(target, this.changed)
        disconnect = () => {
          for (const [target, changed] of resizes) if (changed === this.changed) resizes.delete(target)
        }
      },
    )
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly moved: (entries: readonly { isIntersecting: boolean }[]) => void) {}
        observe = () => moves.add(this.moved)
        disconnect = () => moves.delete(this.moved)
      },
    )
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
    fixture = TestBed.createComponent(Page)
    document.body.append(fixture.nativeElement as HTMLElement)
    await pass()
  })

  afterEach(() => {
    fixture.destroy()
    expect(hint()).toBeNull()
    expect(resizes.size + moves.size).toBe(0)
    resizes.clear()
    moves.clear()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('names an icon after the pointer has rested on it, out of the accessibility tree, and never natively', async () => {
    pointer(byId('icon'), 'pointerenter')
    await pass(200)
    expect(hint()).toBeNull()
    await pass(200)
    expect(hint()).toBe('Thu gọn thanh điều hướng')
    expect(document.querySelector('vs-hint-panel')?.getAttribute('aria-hidden')).toBe('true')
    expect(byId('icon').getAttribute('aria-label')).toBe('Thu gọn thanh điều hướng')
    expect(byId('icon').hasAttribute('aria-describedby')).toBe(false)
    expect(document.querySelector('[title]')).toBeNull()
  })

  it('stays away when the pointer only crosses the element', async () => {
    pointer(byId('icon'), 'pointerenter')
    await pass(100)
    pointer(byId('icon'), 'pointerleave')
    await pass(1000)
    expect(hint()).toBeNull()
  })

  it('waits for the pointer to move onto the hint, and closes when it leaves both', async () => {
    await hover('icon')
    pointer(byId('icon'), 'pointerleave')
    // A hand that is slow to cross the gap.
    await pass(250)
    const pane = document.querySelector('.cdk-overlay-pane')
    if (!pane) throw new Error('no hint')
    pointer(pane, 'pointerenter')
    await pass(1000)
    expect(hint()).toBe('Thu gọn thanh điều hướng')
    pointer(pane, 'pointerdown')
    expect(hint()).toBe('Thu gọn thanh điều hướng')
    pointer(pane, 'pointerleave')
    await pass(400)
    expect(hint()).toBeNull()
  })

  it('forgets the pointer that was on a hint closed by Escape', async () => {
    await hover('icon')
    const pane = document.querySelector('.cdk-overlay-pane')
    if (!pane) throw new Error('no hint')
    pointer(byId('icon'), 'pointerleave')
    pointer(pane, 'pointerenter')
    press('Escape')
    expect(hint()).toBeNull()
    await tabTo('icon')
    expect(hint()).not.toBeNull()
    byId('icon').blur()
    expect(hint()).toBeNull()
  })

  it('opens at once for the keyboard and closes with the focus', async () => {
    await tabTo('icon')
    expect(hint()).toBe('Thu gọn thanh điều hướng')
    await tabTo('next')
    expect(hint()).toBe('Xóa ảnh 2')
    expect(document.querySelectorAll('vs-hint-panel')).toHaveLength(1)
    byId('next').blur()
    await pass()
    expect(hint()).toBeNull()
  })

  it('stays with the focus when the pointer leaves, and with the pointer when the focus leaves', async () => {
    await tabTo('icon')
    pointer(byId('icon'), 'pointerenter')
    pointer(byId('icon'), 'pointerleave')
    await pass(1000)
    expect(hint()).not.toBeNull()
    pointer(byId('icon'), 'pointerenter')
    byId('icon').blur()
    await pass(1000)
    expect(hint()).not.toBeNull()
    pointer(byId('icon'), 'pointerleave')
    await pass(1000)
    expect(hint()).toBeNull()
  })

  it('does not open for a focus the keyboard did not give', async () => {
    vi.spyOn(byId('icon'), 'matches').mockReturnValue(false)
    byId('icon').focus()
    await pass(1000)
    expect(hint()).toBeNull()
  })

  it('shows one hint at a time', async () => {
    await tabTo('icon')
    await hover('next')
    expect(document.querySelectorAll('vs-hint-panel')).toHaveLength(1)
    expect(hint()).toBe('Xóa ảnh 2')
  })

  it('closes on Escape before the dialog around it, and leaves the other keys to the dialog', async () => {
    fixture.componentInstance.open.set(true)
    await pass()
    await tabTo('inside')
    expect(hint()).toBe('Bỏ dòng 1')
    press('a')
    expect(hint()).toBe('Bỏ dòng 1')
    press('Escape')
    await pass()
    expect(hint()).toBeNull()
    expect(fixture.componentInstance.open()).toBe(true)
    press('Escape')
    await pass()
    expect(fixture.componentInstance.open()).toBe(false)
  })

  it('closes for a press, on the element or elsewhere, and the press still counts', async () => {
    await hover('icon')
    pointer(byId('icon'), 'pointerdown')
    expect(hint()).toBeNull()
    byId('icon').click()
    expect(fixture.componentInstance.presses()).toBe(1)
    await tabTo('next')
    pointer(document.body, 'pointerdown')
    expect(hint()).toBeNull()
  })

  it('does not open after a press that came before it', async () => {
    pointer(byId('icon'), 'pointerenter')
    await pass(200)
    pointer(byId('icon'), 'pointerdown')
    await pass(1000)
    expect(hint()).toBeNull()
  })

  it('listens to the page only while it is in use', async () => {
    const added = vi.spyOn(document, 'addEventListener')
    await hover('icon')
    const signals = added.mock.calls.flatMap(([type, , options]) =>
      ['scroll', 'pointerdown'].includes(type) && typeof options === 'object' ? [options.signal] : [],
    )
    expect(signals.map((signal) => signal?.aborted)).toEqual([false, false])
    pointer(byId('icon'), 'pointerleave')
    await pass(1000)
    expect(hint()).toBeNull()
    expect(signals.map((signal) => signal?.aborted)).toEqual([true, true])
  })

  it('closes when the page scrolls under the pointer, and follows an element the keyboard scrolled to', async () => {
    await hover('icon')
    document.dispatchEvent(new Event('scroll'))
    expect(hint()).toBeNull()
    pointer(byId('icon'), 'pointerleave')
    await tabTo('next')
    document.dispatchEvent(new Event('scroll'))
    expect(hint()).toBe('Xóa ảnh 2')
  })

  it('leaves the screen with its element, and comes back with it', async () => {
    await tabTo('icon')
    move(false)
    expect(hint()).toBeNull()
    move(true)
    await pass()
    expect(hint()).toBe('Thu gọn thanh điều hướng')
  })

  it.each([
    { by: 'the focus', reach: async () => tabTo('cut') },
    {
      by: 'the pointer',
      reach: async () => {
        vi.spyOn(byId('cut'), 'matches').mockReturnValue(true)
        await hover('cut')
      },
    },
  ])('comes and goes as the text is cut or fits while $by stays, until Escape', async ({ reach }) => {
    width('cut', 100, 100)
    await reach()
    expect(hint()).toBeNull()
    for (const box of [100, 240, 100]) {
      resize('cut', 240, box)
      await pass()
      expect(hint(), String(box)).toBe(box < 240 ? LONG : null)
    }
    press('Escape')
    expect(hint()).toBeNull()
    resize('cut', 240, 240)
    resize('cut', 240, 100)
    await pass(1000)
    expect(hint()).toBeNull()
  })

  it('does not come for a text that is cut after the pointer has left it', async () => {
    width('cut', 100, 100)
    await hover('cut')
    pointer(byId('cut'), 'pointerleave')
    await pass(1000)
    resize('cut', 240, 100)
    expect(hint()).toBeNull()
  })

  it('shows the label beside an icon while the label is cut', async () => {
    width('item', 200, 200)
    width('label', 240, 100)
    await hover('item')
    expect(hint()).toBe(LONG)
    resize('label', 100, 100)
    expect(hint()).toBeNull()
  })

  it('shows a cut text while it is cut, until it fits again', async () => {
    width('cut', 100, 100)
    await hover('cut')
    expect(hint()).toBeNull()
    pointer(byId('cut'), 'pointerleave')
    width('cut', 240, 100)
    await hover('cut')
    expect(hint()).toBe(LONG)
    resize('cut', 240, 240)
    expect(hint()).toBeNull()
  })

  it('follows the window where it opened or closed at a size that no frame has shown, of which no observer tells', async () => {
    width('cut', 240, 300)
    await tabTo('cut')
    for (const [between, then] of [
      [100, 300],
      [100, 100],
      [300, 100],
    ] as const) {
      // Something else asks at a size that is gone when the browser draws; then only the window says that it changed.
      width('cut', 240, between)
      move(true)
      await pass()
      expect(hint()).toBe(between < 240 ? LONG : null)
      width('cut', 240, then)
      window.dispatchEvent(new Event('resize'))
      await pass()
      expect(hint()).toBe(then < 240 ? LONG : null)
    }
    // Escape closes it for good.
    press('Escape')
    window.dispatchEvent(new Event('resize'))
    await pass()
    expect(hint()).toBeNull()
  })

  it('follows the words of its element while open', async () => {
    width('cut', 240, 100)
    await hover('cut')
    fixture.componentInstance.name.set('Trà đào cam sả hạt chia cỡ lớn')
    await pass()
    expect(hint()).toBe('Trà đào cam sả hạt chia cỡ lớn')
    await tabTo('icon')
    fixture.componentInstance.label.set('Mở rộng thanh điều hướng')
    await pass()
    expect(hint()).toBe('Mở rộng thanh điều hướng')
  })

  it('leaves a tap on a link or a button to its action, and shows a cut text to a tap', async () => {
    width('cut', 240, 100)
    width('plain', 240, 100)
    for (const id of ['icon', 'cut', 'plain']) {
      pointer(byId(id), 'pointerenter', 'touch')
      await pass(1000)
      expect(hint(), id).toBeNull()
    }
    const tap = async (id: string) => {
      for (const type of ['pointerdown', 'pointerup', 'pointerleave']) pointer(byId(id), type, 'touch')
      byId(id).click()
      await pass(1000)
    }
    await tap('icon')
    await tap('cut')
    expect(hint()).toBeNull()
    expect(fixture.componentInstance.presses()).toBe(1)
    // The click on a label is followed by one on its checkbox.
    await tap('box')
    expect(hint()).toBe('Xem tài khoản người dùng')
    expect(byId('box').querySelector('input')?.checked).toBe(true)
    await tap('plain')
    expect(hint()).toBe(LONG)
    pointer(document.body, 'pointerdown', 'touch')
    expect(hint()).toBeNull()
  })

  it('describes the control by a detail its name does not have', async () => {
    const input = byId('box').querySelector('input')
    const description = document.getElementById(input?.getAttribute('aria-describedby') ?? '')
    expect(description?.textContent).toBe('Xem tài khoản người dùng')
    expect(byId('box').hasAttribute('aria-describedby')).toBe(false)
    await hover('box')
    expect(hint()).toBe('Xem tài khoản người dùng')
  })

  it('goes with its element, and so does the description', async () => {
    await tabTo('icon')
    const input = byId('box').querySelector('input')
    expect(input?.hasAttribute('aria-describedby')).toBe(true)
    fixture.componentInstance.present.set(false)
    await pass()
    expect(hint()).toBeNull()
    expect(input?.hasAttribute('aria-describedby')).toBe(false)
  })
})
