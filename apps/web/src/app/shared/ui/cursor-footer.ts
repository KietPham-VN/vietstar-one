import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { LucideChevronLeft, LucideChevronRight } from '@lucide/angular'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzSelectModule } from 'ng-zorro-antd/select'
import { errorMessage } from '../../core/errors'
import type { CursorPages } from '../../core/forms/cursor-pages'

/** Page sizes of every staff list. */
export const PAGE_SIZES = [10, 25, 50] as const

/**
 * Table footer for cursor-paginated lists: rows per page, the page number
 * and previous/next, plus an inline error with a retry when the next page
 * failed to load. Renders nothing for a single page of results. The server
 * only knows cursors: there is no page count and no jump to a page.
 */
@Component({
  selector: 'vs-cursor-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzAlertModule, NzButtonModule, NzSelectModule, LucideChevronLeft, LucideChevronRight],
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
            <nz-select
              class="w-20"
              nzSize="small"
              [nzId]="sizeId"
              [ngModel]="pageSize()"
              (ngModelChange)="pageSizeChange.emit($event)"
              [nzOptions]="sizeOptions()"
            />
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
  readonly pages = input.required<CursorPages<unknown>>()
  readonly rowCount = input.required<number>()
  readonly pageSize = input.required<number>()
  readonly pageSizeOptions = input<readonly number[]>(PAGE_SIZES)
  /** Without a listener the page size cannot be changed. */
  readonly pageSizeChange = output<number>()
  readonly sizable = input(true)

  protected readonly sizeId = `vs-page-size-${Math.random().toString(36).slice(2, 8)}`
  protected readonly sizeOptions = computed(() => this.pageSizeOptions().map((size) => ({ label: String(size), value: size })))
  protected readonly nextErrorMessage = computed(() => errorMessage(this.pages().nextError()))
  protected readonly visible = computed(
    () => this.pages().hasPrevious() || this.pages().hasNext() || (this.sizable() && this.rowCount() > 0),
  )
}
