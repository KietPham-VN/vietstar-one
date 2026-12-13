import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { LucideSearch, LucideX } from '@lucide/angular'
import { AuditService } from '@vietstar/api-client/identity/audit'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { cursorPagesFor } from '../../../core/forms/cursor-pages'
import { injectInfiniteQuery } from '../../../core/query/query'
import { optionalString } from '../../../core/routing/search-params'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'

const PAGE_SIZE = 50

@Component({
  selector: 'vs-audit-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    FormsModule,
    RouterLink,
    LucideSearch,
    LucideX,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    CursorFooter,
    DateTime,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header title="Nhật ký kiểm tra" description="Các sự kiện bảo mật được ghi lại bởi hệ thống." />
    <form role="search" (submit)="$event.preventDefault(); apply()">
      <div class="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface p-2">
        <label for="audit-resource" class="sr-only">Lọc theo mã đối tượng</label>
        <input
          nz-input
          id="audit-resource"
          name="resourceId"
          type="search"
          class="min-w-56 flex-1 font-mono"
          placeholder="Lọc theo mã đối tượng"
          [ngModel]="draft()"
          (ngModelChange)="draft.set($event)"
        />
        <button nz-button type="submit"><svg lucideSearch class="size-4" aria-hidden="true"></svg>Tìm kiếm</button>
        @if (resourceId()) {
          <a nz-button nzType="text" routerLink="/admin/audit"><svg lucideX class="size-4" aria-hidden="true"></svg>Xóa bộ lọc</a>
        }
        @if (records.data()) {
          <span class="ml-auto px-2 text-body-sm text-muted tabular-nums">{{ rows().length }} bản ghi trên trang này</span>
        }
      </div>
    </form>
    <vs-query-state [query]="records" [skeleton]="{ columns: 5, rows: 8 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
            <caption class="sr-only">
              Nhật ký kiểm tra
            </caption>
            <thead>
              <tr>
                <th>Thời điểm</th>
                <th>Hành động</th>
                <th>Đối tượng</th>
                <th>Người thực hiện</th>
                <th>Mã yêu cầu</th>
              </tr>
            </thead>
            <tbody>
              @for (record of table.data; track record.id) {
                <tr>
                  <td><vs-date-time [value]="record.occurredAt" /></td>
                  <td><ng-container [ngTemplateOutlet]="mono" [ngTemplateOutletContext]="{ $implicit: record.action }" /></td>
                  <td>
                    <div class="min-w-0">
                      <ng-container [ngTemplateOutlet]="mono" [ngTemplateOutletContext]="{ $implicit: record.resourceType }" />
                      @if (record.resourceId) {
                        <a
                          routerLink="/admin/audit"
                          [queryParams]="{ resourceId: record.resourceId }"
                          class="block font-mono text-mono-sm text-muted hover:text-primary hover:underline"
                          >{{ record.resourceId }}</a
                        >
                      }
                    </div>
                  </td>
                  <td><ng-container [ngTemplateOutlet]="mono" [ngTemplateOutletContext]="{ $implicit: record.actorId }" /></td>
                  <td><ng-container [ngTemplateOutlet]="mono" [ngTemplateOutletContext]="{ $implicit: record.requestId }" /></td>
                </tr>
              }
            </tbody>
          </nz-table>
          <ng-template #empty><vs-empty-state title="Không có bản ghi nào." /></ng-template>
          <ng-template #mono let-value>
            @if (value) {
              <code class="font-mono text-mono-sm break-all">{{ value }}</code>
            } @else {
              <span class="text-faint">—</span>
            }
          </ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize" [sizable]="false" />
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class AuditPage {
  private readonly router = inject(Router)
  readonly resourceIdParam = input<string>(undefined, { alias: 'resourceId' })
  protected readonly resourceId = computed(() => optionalString(this.resourceIdParam(), 200)?.trim() || undefined)
  protected readonly draft = linkedSignal(() => this.resourceId() ?? '')
  protected readonly pageSize = PAGE_SIZE
  protected readonly records = injectInfiniteQuery(() => ({
    method: AuditService.method.listAuditRecords,
    input: { pageSize: PAGE_SIZE, pageToken: '', resourceId: this.resourceId() ?? '' },
    pageParamKey: 'pageToken',
    getNextPageParam: (last) => last.nextPageToken || undefined,
  }))
  protected readonly pages = cursorPagesFor(this.records, () => this.resourceId())
  protected readonly rows = computed(() => this.pages.page()?.records ?? [])

  protected apply(): void {
    const resourceId = this.draft().trim()
    void this.router.navigate(['/admin/audit'], { queryParams: resourceId ? { resourceId } : {} })
  }
}
