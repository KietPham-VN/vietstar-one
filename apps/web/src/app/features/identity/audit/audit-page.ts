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
import { Identifier, shortId } from '../../../shared/ui/identifier'
import { EmptyState } from '../../../shared/ui/states'
import { auditActionLabel, auditResourceTypeLabel } from './audit-labels'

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
    Identifier,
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
        @if (resource()) {
          <a nz-button nzType="text" routerLink="/admin/audit"><svg lucideX class="size-4" aria-hidden="true"></svg>Xóa bộ lọc</a>
        }
        @if (pages.page()) {
          <span class="ml-auto px-2 text-body-sm text-muted tabular-nums">{{ rows().length }} bản ghi trên trang này</span>
        }
      </div>
    </form>
    <vs-query-state [query]="pages" [skeleton]="{ columns: 5, rows: 8 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <nz-table
            #table
            [nzData]="rows()"
            [nzFrontPagination]="false"
            [nzShowPagination]="false"
            [nzNoResult]="empty"
            [nzScroll]="{ x: '960px' }"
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
                <th nzWidth="152px">Mã yêu cầu</th>
              </tr>
            </thead>
            <tbody>
              @for (record of table.data; track record.id) {
                <tr>
                  <td class="whitespace-nowrap"><vs-date-time [value]="record.occurredAt" /></td>
                  <td>
                    @if (actionLabel(record.action); as label) {
                      <div class="text-label-lg text-foreground">{{ label }}</div>
                      <code class="font-mono text-mono-sm break-all text-muted">{{ record.action }}</code>
                    } @else {
                      <code class="font-mono text-mono-sm break-all">{{ record.action }}</code>
                    }
                  </td>
                  <td>
                    @if (resourceTypeLabel(record.resourceType); as label) {
                      <div class="text-body-md text-foreground">{{ label }}</div>
                      <code class="block font-mono text-mono-sm break-all text-muted">{{ record.resourceType }}</code>
                    } @else {
                      <code class="block font-mono text-mono-sm break-all">{{ record.resourceType }}</code>
                    }
                    @if (record.resourceId) {
                      <vs-identifier [value]="record.resourceId" label="mã đối tượng">
                        <a
                          routerLink="/admin/audit"
                          [queryParams]="{ resourceId: record.resourceId }"
                          class="font-mono text-mono-sm text-muted hover:text-primary hover:underline"
                          >{{ shortId(record.resourceId) }}<span class="sr-only"> (lọc theo đối tượng này)</span></a
                        >
                      </vs-identifier>
                    }
                  </td>
                  <td>
                    @if (record.actorId) {
                      @if (record.actorName) {
                        <span class="text-body-md text-foreground" [attr.title]="record.actorId">{{ record.actorName }}</span>
                      } @else {
                        <span class="text-body-md text-muted" [attr.title]="record.actorId">Không rõ người dùng</span>
                      }
                    } @else {
                      <div class="text-label-lg text-foreground">Hệ thống</div>
                      <div class="text-body-sm text-muted">Không ghi nhận người thực hiện</div>
                    }
                  </td>
                  <td>
                    @if (record.requestId) {
                      <vs-identifier [value]="record.requestId" label="mã yêu cầu" />
                    } @else {
                      <span class="text-faint">—</span>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </nz-table>
          <ng-template #empty><vs-empty-state title="Không có bản ghi nào." /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize" [sizable]="false" />
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class AuditPage {
  private readonly router = inject(Router)
  readonly resourceId = input<string>()
  protected readonly resource = computed(() => optionalString(this.resourceId(), 200)?.trim() || undefined)
  protected readonly draft = linkedSignal(() => this.resource() ?? '')
  protected readonly pageSize = PAGE_SIZE
  protected readonly actionLabel = auditActionLabel
  protected readonly resourceTypeLabel = auditResourceTypeLabel
  protected readonly shortId = shortId
  protected readonly pages = injectCursorPages(() => ({
    method: AuditService.method.listAuditRecords,
    input: (pageToken) => ({ pageSize: PAGE_SIZE, pageToken, resourceId: this.resource() ?? '' }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly rows = computed(() => this.pages.page()?.records ?? [])

  protected apply(): void {
    const resourceId = this.draft().trim()
    void this.router.navigate(['/admin/audit'], { queryParams: resourceId ? { resourceId } : {} })
  }
}
