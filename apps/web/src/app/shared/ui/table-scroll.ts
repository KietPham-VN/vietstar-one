import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, type ElementRef, inject, signal, viewChild } from '@angular/core'

const NOTHING_HIDDEN = { before: false, after: false }

/**
 * The frame of a table that a narrow screen has no room for: `<vs-table-scroll><nz-table …></vs-table-scroll>`. The
 * table scrolls sideways inside its panel, a shadow at an edge says that more is hidden there, and the keyboard scrolls
 * it like any region that takes the focus, named after the table's caption. A table that fits is left as it is.
 *
 * Give the table a least width (`class="block min-w-180"`) at which its texts still read well: without one they are
 * squeezed to a word a line first. The message of an empty table (`vs-empty-state`) stays within the part in sight,
 * however wide the headers are. Not `nzScroll`, which gives every column the same width at every screen size and cannot
 * be scrolled with the keyboard.
 */
@Component({
  selector: 'vs-table-scroll',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'relative block overflow-hidden' },
  template: `
    <div
      #frame
      class="@container overflow-x-auto focus-visible:-outline-offset-2 [&_vs-empty-state]:sticky [&_vs-empty-state]:left-4 [&_vs-empty-state]:w-[calc(100cqw-2rem)] [&_vs-empty-state]:px-0"
      [attr.role]="name() ? 'region' : null"
      [attr.tabindex]="name() ? 0 : null"
      [attr.aria-label]="name() || null"
      (scroll)="look()"
    >
      <ng-content />
    </div>
    @if (hidden().before) {
      <span data-more="before" class="pointer-events-none absolute inset-y-0 -left-px w-px shadow-[0_0_8px_3px_var(--overlay)]"></span>
    }
    @if (hidden().after) {
      <span data-more="after" class="pointer-events-none absolute inset-y-0 -right-px w-px shadow-[0_0_8px_3px_var(--overlay)]"></span>
    }
  `,
})
export class TableScroll {
  private readonly frame = viewChild.required<ElementRef<HTMLElement>>('frame')
  /** The table's caption while the table is wider than the frame. */
  protected readonly name = signal('')
  /** At which edge something is hidden. */
  protected readonly hidden = signal(NOTHING_HIDDEN)

  constructor() {
    const destroyed = inject(DestroyRef)
    afterNextRender(() => {
      const frame = this.frame().nativeElement
      const sizes = new ResizeObserver(() => {
        this.look()
      })
      sizes.observe(frame)
      // The table grows with its rows while the frame keeps its size.
      const table = frame.querySelector('table')
      if (table) sizes.observe(table)
      destroyed.onDestroy(() => {
        sizes.disconnect()
      })
    })
  }

  protected look(): void {
    const frame = this.frame().nativeElement
    // A pixel is lost to rounding.
    const more = frame.scrollWidth - frame.clientWidth
    this.name.set(more > 1 ? (frame.querySelector('caption')?.textContent.trim() ?? '') : '')
    this.hidden.set(more > 1 ? { before: frame.scrollLeft > 1, after: frame.scrollLeft < more - 1 } : NOTHING_HIDDEN)
  }
}
