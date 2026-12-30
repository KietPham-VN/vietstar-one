import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, output } from '@angular/core'
import { LucideArrowDown, LucideArrowUp, LucideRotateCcw, LucideX } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { type SortColumn, sortKey } from './sort'

/**
 * The second row of a list's filter bar: the order (chosen here below Tailwind's `lg`, where the headers scroll away),
 * the resets and how many records are shown. It keeps its height, so the filters above never move when a reset
 * appears; on a phone the count has a line of its own, kept while the list loads. It announces the new count without
 * moving the focus.
 */
@Component({
  selector: 'vs-list-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, LucideArrowDown, LucideArrowUp, LucideRotateCcw, LucideX],
  host: { class: 'flex min-h-9 flex-wrap items-center gap-2' },
  template: `
    @if (columns().length > 0) {
      <span class="flex flex-wrap items-center gap-2 lg:hidden">
        <label [for]="sortId" class="text-label-md text-muted">Sắp xếp theo</label>
        <select #field [id]="sortId" class="vs-native-select" (change)="sortChange.emit(field.value)">
          @if (!fallback()) {
            <option value="" [selected]="!key()">Mặc định</option>
          }
          @for (column of columns(); track column.key) {
            <option [value]="column.key" [selected]="column.key === key()">{{ column.label }}</option>
          }
        </select>
        <button nz-button type="button" [disabled]="!key()" (click)="turn()">
          @if (descending()) {
            <svg lucideArrowDown class="size-4" aria-hidden="true"></svg>
          } @else {
            <svg lucideArrowUp class="size-4" aria-hidden="true"></svg>
          }
          <span><span class="sr-only">Chiều sắp xếp: </span>{{ descending() ? 'Giảm dần' : 'Tăng dần' }}</span>
        </button>
      </span>
    }
    @if (filtered()) {
      <button nz-button nzType="text" type="button" (click)="leave(); cleared.emit()">
        <svg lucideX class="size-4" aria-hidden="true"></svg>Xóa bộ lọc
      </button>
    }
    @if (sort() !== fallback()) {
      <button nz-button nzType="text" type="button" (click)="leave(); sortChange.emit('')">
        <svg lucideRotateCcw class="size-4" aria-hidden="true"></svg>Về thứ tự mặc định
      </button>
    }
    <span role="status" class="ml-auto min-h-4 px-2 text-right text-body-sm text-muted tabular-nums max-sm:w-full">{{ count() }}</span>
  `,
})
export class ListStatus {
  /** What is shown, in words ("25 người dùng trên trang này"); empty while the list loads. */
  readonly count = input.required<string>()
  readonly filtered = input(false)
  readonly columns = input<readonly SortColumn[]>([])
  readonly sort = input('')
  /** The list's own order; empty when it is by none of the columns. */
  readonly fallback = input('')
  readonly cleared = output()
  /** The new order; empty for the list's own. */
  readonly sortChange = output<string>()

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)
  protected readonly sortId = `vs-sort-${Math.random().toString(36).slice(2, 8)}`
  protected readonly key = computed(() => sortKey(this.sort()))
  protected readonly descending = computed(() => this.sort().startsWith('-'))

  protected turn(): void {
    this.sortChange.emit(this.descending() ? this.key() : `-${this.key()}`)
  }

  /** The pressed reset disappears: the focus goes to the first filter in sight, or the button that shows them. */
  protected leave(): void {
    const search = this.host.nativeElement.closest('[role="search"]')
    for (const control of ['input, select', 'button'].flatMap((kind) => [...(search?.querySelectorAll<HTMLElement>(kind) ?? [])])) {
      // Has no effect on a control that is not drawn.
      control.focus()
      if (document.activeElement === control) return
    }
  }
}
