import { DOCUMENT } from '@angular/common'
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  type ElementRef,
  inject,
  Injectable,
  input,
  output,
  viewChild,
} from '@angular/core'
import { LucideArrowDown, LucideArrowUp, LucideArrowUpDown } from '@lucide/angular'

/** A column a list can be ordered by: its key in the address and the request, and its name. */
export interface SortColumn {
  readonly key: string
  readonly label: string
}

/** The order `value` names (`key`, or `-key` for descending) when `columns` has it, otherwise `fallback`. */
export function sortOf(columns: readonly SortColumn[], value: string | undefined, fallback = ''): string {
  return columns.some(({ key }) => value === key || value === `-${key}`) ? (value ?? fallback) : fallback
}

/** The column key of an order; empty without one. */
export function sortKey(sort: string): string {
  return sort.replace(/^-/, '')
}

/**
 * The order after a press on the header of `key`: ascending, then descending, then the list's own order (empty). A
 * column the list is ordered by anyway, descending, only turns around.
 */
export function nextSort(key: string, sort: string, fallback = ''): string {
  const descending = `-${key}`
  const step = new Map([
    [key, fallback === descending ? '' : descending],
    [descending, fallback === descending ? key : ''],
  ])
  return step.get(sort) ?? key
}

/** The header pressed last: the table is rendered anew with the ordered rows, and the focus returns to it there. */
@Injectable({ providedIn: 'root' })
class PressedHeader {
  at: string | undefined
}

/** A table header that orders the list by its column; the whole list is ordered, not the rows on the page. */
@Component({
  // An attribute, so the cell stays a `<th>` of the table.
  // eslint-disable-next-line @angular-eslint/component-selector -- see above
  selector: 'th[vsSort]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideArrowDown, LucideArrowUp, LucideArrowUpDown],
  host: { '[attr.aria-sort]': 'state()' },
  template: `
    <button
      #button
      type="button"
      class="-mx-1 inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-xs px-1 text-left hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
      (click)="press()"
    >
      <ng-content />
      @switch (state()) {
        @case ('ascending') {
          <svg lucideArrowUp class="size-3.5 shrink-0 text-primary" aria-hidden="true"></svg>
        }
        @case ('descending') {
          <svg lucideArrowDown class="size-3.5 shrink-0 text-primary" aria-hidden="true"></svg>
        }
        @default {
          <svg lucideArrowUpDown class="size-3.5 shrink-0 text-faint" aria-hidden="true"></svg>
        }
      }
    </button>
  `,
})
export class SortHeader {
  /** The column's key. */
  readonly vsSort = input.required<string>()
  /** The list's order now. */
  readonly sort = input.required<string>()
  /** The list's own order. */
  readonly fallback = input('')
  /** The new order; empty for the list's own. */
  readonly sortChange = output<string>()

  protected readonly state = computed(() => {
    if (sortKey(this.sort()) !== this.vsSort()) return 'none'
    return this.sort().startsWith('-') ? 'descending' : 'ascending'
  })
  private readonly document = inject(DOCUMENT)
  private readonly pressed = inject(PressedHeader)
  private readonly button = viewChild.required<ElementRef<HTMLButtonElement>>('button')

  constructor() {
    afterNextRender(() => {
      if (this.pressed.at !== this.place()) return
      this.pressed.at = undefined
      // Not when the user has moved on to another control while the list was loading.
      if (this.document.activeElement === this.document.body) this.button().nativeElement.focus()
    })
  }

  protected press(): void {
    this.pressed.at = this.place()
    this.sortChange.emit(nextSort(this.vsSort(), this.sort(), this.fallback()))
  }

  private place(): string {
    return `${this.document.location.pathname} ${this.vsSort()}`
  }
}
