import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { AuditActorKind, AuditService } from '@vietstar/api-client/identity/audit'
import { NzTableModule } from 'ng-zorro-antd/table'
import { BUSINESS_TIME_ZONE } from '../../../core/format/format'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { AuditFilters, injectAuditFilters } from '../../../shared/ui/audit-filters'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { SortHeader } from '../../../shared/ui/sort'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { auditActionLabel, auditResourceName, auditResourceTypeLabel, IDENTITY_AUDIT } from './audit-labels'

const ACTOR_KINDS = {
  '': AuditActorKind.UNSPECIFIED,
  user: AuditActorKind.USER,
  system: AuditActorKind.SYSTEM,
  unknown: AuditActorKind.UNKNOWN,
}

@Component({
  selector: 'vs-audit-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzTableModule, AuditFilters, CursorFooter, DateTime, PageHeader, QueryState, SortHeader, EmptyState, TableScroll],
  template: `
    <vs-page-header title="Nhật ký kiểm tra" description="Các sự kiện bảo mật được ghi lại bởi hệ thống." />
    <vs-audit-filters [state]="audit" [count]="count()" />
    @if (audit.value().resourceId) {
      <p class="mb-3 text-body-md text-muted" data-testid="audit-resource-filter">
        Đang xem các bản ghi của một đối tượng{{ filtered() ? ': ' + filtered() : '' }}.
      </p>
    }
    @if (!audit.problem()) {
      <vs-query-state [query]="pages" [skeleton]="{ columns: 4, rows: 8 }">
        <ng-template>
          <div class="overflow-hidden rounded-md border border-border bg-surface">
            <vs-table-scroll>
              <nz-table
                #table
                class="block min-w-200"
                [nzData]="rows()"
                [nzFrontPagination]="false"
                [nzShowPagination]="false"
                [nzNoResult]="empty"
                nzTableLayout="fixed"
                nzSize="middle"
              >
                <caption class="sr-only">
                  Nhật ký kiểm tra
                </caption>
                <thead>
                  <tr>
                    <th
                      vsSort="occurred_at"
                      nzWidth="168px"
                      fallback="-occurred_at"
                      [sort]="audit.sort()"
                      (sortChange)="audit.go({ sort: $event })"
                    >
                      Thời điểm
                    </th>
                    <th>Hành động</th>
                    <th>Đối tượng</th>
                    <th nzWidth="200px">Người thực hiện</th>
                  </tr>
                </thead>
                <tbody>
                  @for (record of table.data; track record.id) {
                    <tr>
                      <td class="whitespace-nowrap"><vs-date-time [value]="record.occurredAt" [timeZone]="timeZone" /></td>
                      <td>
                        <div class="text-label-lg text-foreground">{{ actionLabel(record.action) ?? 'Hành động khác' }}</div>
                      </td>
                      <td>
                        <div class="text-body-sm text-muted">{{ resourceTypeLabel(record.resourceType) ?? 'Đối tượng khác' }}</div>
                        @if (resourceName(record); as name) {
                          <a
                            [routerLink]="[]"
                            queryParamsHandling="merge"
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
            </vs-table-scroll>
            <ng-template #empty
              ><vs-empty-state
                title="Không có bản ghi nào."
                [description]="audit.active() ? 'Thử bỏ bớt bộ lọc hoặc chọn khoảng ngày khác.' : undefined"
            /></ng-template>
            <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
          </div>
        </ng-template>
      </vs-query-state>
    }
  `,
})
export class AuditPage {
  protected readonly audit = injectAuditFilters(IDENTITY_AUDIT)
  protected readonly pageSize = signal(25)
  protected readonly timeZone = BUSINESS_TIME_ZONE
  protected readonly actionLabel = auditActionLabel
  protected readonly resourceTypeLabel = auditResourceTypeLabel
  protected readonly resourceName = auditResourceName
  protected readonly pages = injectCursorPages(() => {
    if (this.audit.problem()) return null
    const input = { ...this.audit.request(), actorKind: ACTOR_KINDS[this.audit.value().who], pageSize: this.pageSize() }
    return {
      method: AuditService.method.listAuditRecords,
      input: (pageToken: string) => ({ ...input, pageToken }),
      nextPageToken: (page: { nextPageToken: string }) => page.nextPageToken,
    }
  })
  protected readonly rows = computed(() => this.pages.page()?.records ?? [])
  protected readonly count = computed(() => (this.pages.page() ? `${String(this.rows().length)} bản ghi trên trang này` : ''))
  /** The resource the address filters by, in words: every record on the page is about it. */
  protected readonly filtered = computed(() => {
    const record = this.rows().at(0)
    return record ? auditResourceName(record) : ''
  })
}
