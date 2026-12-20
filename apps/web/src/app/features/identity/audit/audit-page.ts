import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { LucideSearch, LucideX } from '@lucide/angular'
import { AuditService } from '@vietstar/api-client/identity/audit'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { injectCursorPages } from '../../../core/query/query'
import { optionalString } from '../../../core/routing/search-params'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { auditActionLabel, auditResourceName, auditResourceTypeLabel } from './audit-labels'

const PAGE_SIZE = 50

@Component({
  selector: 'vs-audit-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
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
        <label for="audit-search" class="sr-only">Tìm theo tên người dùng hoặc vai trò</label>
        <input
          nz-input
          id="audit-search"
          name="q"
          type="search"
          class="min-w-56 flex-1"
          maxlength="100"
          placeholder="Tìm theo tên người dùng hoặc vai trò"
          [ngModel]="draft()"
          (ngModelChange)="draft.set($event)"
        />
        <button nz-button type="submit"><svg lucideSearch class="size-4" aria-hidden="true"></svg>Tìm kiếm</button>
        @if (resource() || search()) {
          <a nz-button nzType="text" routerLink="/admin/audit"><svg lucideX class="size-4" aria-hidden="true"></svg>Xóa bộ lọc</a>
        }
        @if (pages.page()) {
          <span class="ml-auto px-2 text-body-sm text-muted tabular-nums">{{ rows().length }} bản ghi trên trang này</span>
        }
      </div>
    </form>
    @if (resource()) {
      <p class="mb-3 text-body-md text-muted" data-testid="audit-resource-filter">
        Đang xem các bản ghi của một đối tượng{{ filtered() ? ': ' + filtered() : '' }}.
      </p>
    }
    <vs-query-state [query]="pages" [skeleton]="{ columns: 4, rows: 8 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <nz-table
            #table
            [nzData]="rows()"
            [nzFrontPagination]="false"
            [nzShowPagination]="false"
            [nzNoResult]="empty"
            [nzScroll]="{ x: '800px' }"
            nzSize="middle"
          >
            <caption class="sr-only">
              Nhật ký kiểm tra
            </caption>
            <thead>
              <tr>
                <th nzWidth="168px">Thời điểm</th>
                <th>Hành động</th>
                <th>Đối tượng</th>
                <th nzWidth="200px">Người thực hiện</th>
              </tr>
            </thead>
            <tbody>
              @for (record of table.data; track record.id) {
                <tr>
                  <td class="whitespace-nowrap"><vs-date-time [value]="record.occurredAt" /></td>
                  <td>
                    <div class="text-label-lg text-foreground">{{ actionLabel(record.action) ?? 'Hành động khác' }}</div>
                  </td>
                  <td>
                    <div class="text-body-sm text-muted">{{ resourceTypeLabel(record.resourceType) ?? 'Đối tượng khác' }}</div>
                    @if (resourceName(record); as name) {
                      <a
                        routerLink="/admin/audit"
                        [queryParams]="{ resourceId: record.resourceId }"
                        class="text-body-md text-foreground hover:text-primary hover:underline"
                        >{{ name }}<span class="sr-only"> (lọc theo đối tượng này)</span></a
                      >
                    }
                  </td>
                  <td>
                    @if (record.actorId) {
                      @if (record.actorName) {
                        <span class="text-body-md text-foreground">{{ record.actorName }}</span>
                      } @else {
                        <span class="text-body-md text-muted">Không rõ người dùng</span>
                      }
                    } @else {
                      <div class="text-label-lg text-foreground">Hệ thống</div>
                      <div class="text-body-sm text-muted">Không ghi nhận người thực hiện</div>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </nz-table>
          <ng-template #empty
            ><vs-empty-state title="Không có bản ghi nào." [description]="search() ? 'Thử tìm bằng tên khác hoặc xóa bộ lọc.' : undefined"
          /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize" [sizable]="false" />
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class AuditPage {
  private readonly router = inject(Router)
  /** Address filters: one audited resource (set by a row's link) and a name to search for. */
  readonly resourceId = input<string>()
  readonly q = input<string>()
  protected readonly resource = computed(() => optionalString(this.resourceId(), 200)?.trim() || undefined)
  protected readonly search = computed(() => optionalString(this.q(), 100)?.trim() || undefined)
  protected readonly draft = linkedSignal(() => this.search() ?? '')
  protected readonly pageSize = PAGE_SIZE
  protected readonly actionLabel = auditActionLabel
  protected readonly resourceTypeLabel = auditResourceTypeLabel
  protected readonly resourceName = auditResourceName
  protected readonly pages = injectCursorPages(() => ({
    method: AuditService.method.listAuditRecords,
    input: (pageToken) => ({ pageSize: PAGE_SIZE, pageToken, resourceId: this.resource() ?? '', search: this.search() ?? '' }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly rows = computed(() => this.pages.page()?.records ?? [])
  /** The resource the address filters by, in words: every record on the page is about it. */
  protected readonly filtered = computed(() => {
    const record = this.rows().at(0)
    return record ? auditResourceName(record) : ''
  })

  protected apply(): void {
    const q = this.draft().trim()
    const resourceId = this.resource()
    void this.router.navigate(['/admin/audit'], { queryParams: { ...(resourceId ? { resourceId } : {}), ...(q ? { q } : {}) } })
  }
}
