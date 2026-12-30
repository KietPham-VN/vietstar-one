import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { LucideChevronLeft, LucideChevronRight } from '@lucide/angular'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { errorMessage } from '../../core/errors'
import type { Pager } from '../../core/query/cursor-pages'

/** Page sizes of every staff list. */
export const PAGE_SIZES = [10, 25, 50] as const

/**
 * Table footer for cursor-paginated lists: rows per page, the page number
 * and previous/next, plus an inline error with a retry when the next page
 * failed to load. Renders nothing for a single page of results, unless a
 * larger page size was just chosen here: the footer then stays, so that it can
 * be made smaller again. The server only knows cursors: there is no page count
 * and no jump to a page.
 */
@Component({
  selector: 'vs-cursor-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzAlertModule, NzButtonModule, LucideChevronLeft, LucideChevronRight],
  template: `
    @if (visible()) {
      @if (pages().nextError() !== undefined) {
        <div class="border-t border-border px-4 py-3">
          <nz-alert
            nzType="error"
            nzMessage="Không tải được trang tiếp theo"
            [nzDescription]="nextErrorMessage()"
            [nzAction]="retry"
            role="alert"
          />
          <ng-template #retry>
            <button nz-button nzSize="small" type="button" [nzLoading]="pages().busy()" (click)="pages().next()">Thử lại</button>
          </ng-template>
        </div>
      }
      <nav
        aria-label="Phân trang"
        class="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-2 text-body-sm text-muted"
      >
        <div class="flex items-center gap-2">
          @if (sizable()) {
            <label [for]="sizeId" class="whitespace-nowrap">Số dòng mỗi trang</label>
            <select class="vs-native-select w-20" [id]="sizeId" [ngModel]="pageSize()" (ngModelChange)="pageSizeChange.emit($event)">
              @for (size of pageSizeOptions(); track size) {
                <option [ngValue]="size">{{ size }}</option>
              }
            </select>
          }
        </div>
        <div class="flex items-center gap-2">
          <span class="tabular-nums" aria-live="polite">Trang {{ pages().pageIndex() + 1 }}</span>
          <button nz-button nzSize="small" type="button" [disabled]="!pages().hasPrevious() || pages().busy()" (click)="pages().previous()">
            <svg lucideChevronLeft class="size-4"></svg>
            Trước
          </button>
          <button
            nz-button
            nzSize="small"
            type="button"
            [disabled]="!pages().hasNext()"
            [nzLoading]="pages().busy()"
            (click)="pages().next()"
          >
            Sau
            <svg lucideChevronRight class="size-4"></svg>
          </button>
        </div>
      </nav>
    }
  `,
})
export class CursorFooter {
  readonly pages = input.required<Pager>()
  readonly rowCount = input.required<number>()
  readonly pageSize = input.required<number>()
  readonly pageSizeOptions = input<readonly number[]>(PAGE_SIZES)
  /** Without a listener the page size cannot be changed. */
  readonly pageSizeChange = output<number>()
  readonly sizable = input(true)

  protected readonly sizeId = `vs-page-size-${Math.random().toString(36).slice(2, 8)}`
  protected readonly nextErrorMessage = computed(() => errorMessage(this.pages().nextError()))
  /** While the rows of new criteria load the footer stays as it was, with the focus of the page size just chosen. */
  protected readonly visible = linkedSignal<{ pending: boolean; needed: boolean; splittable: boolean }, boolean>({
    source: () => ({
      pending: this.pages().isPending(),
      needed: this.pages().hasPrevious() || this.pages().hasNext(),
      splittable: this.sizable() && this.rowCount() > Math.min(...this.pageSizeOptions()),
    }),
    computation: ({ pending, needed, splittable }, previous) => needed || ((pending || splittable) && (previous?.value ?? false)),
  })
}
