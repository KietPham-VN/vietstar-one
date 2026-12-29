import { AriaDescriber } from '@angular/cdk/a11y'
import { type ConnectedPosition, createFlexibleConnectedPositionStrategy, createOverlayRef, type OverlayRef } from '@angular/cdk/overlay'
import { ComponentPortal } from '@angular/cdk/portal'
import {
  afterRenderEffect,
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  type ComponentRef,
  DestroyRef,
  Directive,
  DOCUMENT,
  ElementRef,
  inject,
  Injector,
  input,
} from '@angular/core'

/** How long the pointer rests on an element before its hint, and how long the hint waits for the pointer to reach it. */
const SHOW_DELAY = 300
const LEAVE_DELAY = 150
const GAP = 6
const MARGIN = 8

const ABOVE: ConnectedPosition = { originX: 'center', originY: 'top', overlayX: 'center', overlayY: 'bottom', offsetY: -GAP }
const BELOW: ConnectedPosition = { originX: 'center', originY: 'bottom', overlayX: 'center', overlayY: 'top', offsetY: GAP }
const AFTER: ConnectedPosition = { originX: 'end', originY: 'center', overlayX: 'start', overlayY: 'center', offsetX: GAP }

const words = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim()

/** What the hint shows; hidden from assistive technology, which has the same words from the element itself. */
@Component({
  selector: 'vs-hint-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'aria-hidden': 'true',
    class: 'block rounded-sm border border-border bg-surface px-2 py-1 text-body-sm break-words text-foreground shadow-overlay',
  },
  template: `{{ text() }}`,
})
export class HintPanel {
  readonly text = input.required<string>()
}

/** The hint on screen: one at a time. */
let shown: Hint | undefined

/**
 * The one hint of the application (DESIGN.md "Hints"), instead of the native `title`, which only a resting mouse shows.
 *
 * - `vsHint` on an icon-only action shows its `aria-label`.
 * - `vsHint` on text cut by an ellipsis shows the whole text, and only while it is cut.
 * - `vsHint="…"` shows a detail that the element does not say; assistive technology reads it as the description.
 *
 * It opens when the pointer rests on the element or the keyboard reaches it, stays while the pointer is on it, and
 * closes on Escape (before the dialog around it), a press, scrolling, or when pointer and focus have left. A tap opens
 * it only on what is not a link or a button, whose one tap stays the action. Nothing needed to finish a task may be in
 * a hint: write it on the page. Not `nz-tooltip`, which opens on hover or on focus but not on both, does not close on
 * Escape and cannot tell whether a text is cut. The public website does not load it.
 */
@Directive({
  selector: '[vsHint]',
  host: {
    '(pointerenter)': 'enter($event)',
    '(pointerleave)': 'leave($event)',
    '(pointerdown)': 'hide()',
    '(pointerup)': 'tap($event)',
    '(focusin)': 'focus()',
    '(focusout)': 'blur()',
  },
})
export class Hint {
  /** A detail to show; without one, the element's `aria-label`, or its own text while cut. */
  readonly detail = input('', { alias: 'vsHint' })
  /** Beside the element instead of above it, for a column of items. */
  readonly beside = input(false, { alias: 'vsHintBeside', transform: booleanAttribute })

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement
  private readonly document = inject(DOCUMENT)
  private readonly injector = inject(Injector)
  private readonly describer = inject(AriaDescriber)
  private overlay: OverlayRef | undefined
  private panel: ComponentRef<HintPanel> | undefined
  private watching: AbortController | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private hovered = false
  private focused = false

  constructor() {
    // The control that takes the focus is the one described: a checkbox inside its label.
    afterRenderEffect((onCleanup) => {
      const detail = this.detail()
      if (!detail) return
      const control = this.host.querySelector('input') ?? this.host
      this.describer.describe(control, detail)
      onCleanup(() => {
        this.describer.removeDescription(control, detail)
      })
    })
    inject(DestroyRef).onDestroy(() => {
      this.hide()
    })
  }

  protected enter(event: PointerEvent): void {
    if (event.pointerType === 'touch') return
    this.hovered = true
    this.after(SHOW_DELAY, () => {
      this.show()
    })
  }

  protected leave(event: PointerEvent): void {
    // A finger leaves as soon as it is lifted: what it opened stays until the next press or scrolling.
    if (event.pointerType === 'touch') return
    this.hovered = false
    this.after(LEAVE_DELAY, () => {
      if (!this.hovered && !this.focused) this.hide()
    })
  }

  protected focus(): void {
    // Not for a click, nor for a dialog that opens with the focus put there by a pointer.
    if (!this.host.matches(':focus-visible, :has(:focus-visible)')) return
    this.focused = true
    this.show()
  }

  protected blur(): void {
    this.focused = false
    if (!this.hovered) this.hide()
  }

  protected tap(event: PointerEvent): void {
    if (event.pointerType === 'touch' && !this.host.closest('a, button')) this.show()
  }

  /** Closes the hint, whatever opened it. */
  hide(): void {
    clearTimeout(this.timer)
    this.watching?.abort()
    this.overlay?.dispose()
    this.watching = this.overlay = this.panel = undefined
    // A hint closed under the pointer never sees it leave.
    this.hovered = false
    if (shown === this) shown = undefined
  }

  private show(): void {
    clearTimeout(this.timer)
    const text = this.text()
    if (this.overlay || !text) return
    shown?.hide()
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the one hint on screen, closed by the next
    shown = this
    const overlay = createOverlayRef(this.injector, {
      positionStrategy: createFlexibleConnectedPositionStrategy(this.injector, this.host)
        .withPositions(this.beside() ? [AFTER, BELOW, ABOVE] : [ABOVE, BELOW])
        .withFlexibleDimensions(false)
        .withViewportMargin(MARGIN)
        .withPush(true),
      // A long name wraps. The stylesheet budget has no room for a class of its own.
      maxWidth: 'min(20rem, calc(100vw - 1rem))',
      // The hint sits outside the page: the counter screens keep their larger scale.
      panelClass: this.host.closest('.vs-pos') ? 'vs-pos' : [],
      // Every other key belongs to what is below: the dialog, the menu.
      eventPredicate: (event) => event instanceof KeyboardEvent && event.key === 'Escape',
    })
    this.overlay = overlay
    this.panel = overlay.attach(new ComponentPortal(HintPanel))
    this.panel.setInput('text', text)
    overlay.keydownEvents().subscribe((event) => {
      event.preventDefault()
      this.hide()
    })
    this.watch(overlay)
  }

  /** While open: the pointer may move onto the hint, and the element may move, change its words or fit them again. */
  private watch(overlay: OverlayRef): void {
    const watching = new AbortController()
    this.watching = watching
    const { signal } = watching
    const pane = overlay.overlayElement
    const refresh = () => {
      const text = this.text()
      if (!text) {
        this.hide()
        return
      }
      this.panel?.setInput('text', text)
      overlay.updatePosition()
    }
    pane.addEventListener(
      'pointerenter',
      () => {
        this.hovered = true
      },
      { signal },
    )
    pane.addEventListener(
      'pointerleave',
      (event) => {
        this.leave(event)
      },
      { signal },
    )
    // A keyboard focus scrolls its element into view: the hint follows it. Any other scrolling closes the hint.
    const scrolled = () => {
      if (this.focused) refresh()
      else this.hide()
    }
    const pressed = ({ target }: Event) => {
      if (!(target instanceof Node && (pane.contains(target) || this.host.contains(target)))) this.hide()
    }
    this.document.addEventListener('scroll', scrolled, { signal, capture: true, passive: true })
    this.document.addEventListener('pointerdown', pressed, { signal, capture: true, passive: true })
    const resized = new ResizeObserver(refresh)
    resized.observe(this.host)
    const changed = new MutationObserver(refresh)
    changed.observe(this.host, { attributes: true, attributeFilter: ['aria-label'], characterData: true, childList: true, subtree: true })
    signal.addEventListener('abort', () => {
      resized.disconnect()
      changed.disconnect()
    })
  }

  /** What there is to show now; empty when the element already says it all. */
  private text(): string {
    const named = this.detail() || words(this.host.getAttribute('aria-label'))
    if (named) return named
    return this.host.scrollWidth > this.host.clientWidth ? words(this.host.textContent) : ''
  }

  private after(delay: number, run: () => void): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(run, delay)
  }
}
