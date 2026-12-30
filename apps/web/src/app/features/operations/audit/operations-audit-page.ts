import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { OperationalActorKind, type OperationalAuditRecord, OperationalAuditService } from '@vietstar/api-client/operations/audit'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { BUSINESS_TIME_ZONE } from '../../../core/format/format'
import { P } from '../../../core/identity/permissions'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { optionalEnum } from '../../../core/routing/search-params'
import { CurrentUser } from '../../../core/session/current-user'
import { AuditFilters, injectAuditFilters } from '../../../shared/ui/audit-filters'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { SortHeader } from '../../../shared/ui/sort'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { injectBranches } from '../shared/operations-data'
import { actionLabel, detailFields, detailSummary, OPERATIONS_AUDIT } from './audit-detail'

const OUTCOMES = ['succeeded', 'denied'] as const

const ACTOR_KINDS = {
  '': OperationalActorKind.UNSPECIFIED,
  user: OperationalActorKind.USER,
  system: OperationalActorKind.SYSTEM,
  unknown: OperationalActorKind.UNKNOWN,
}

/**
 * The operational audit trail (ADR 0015, `operations.audit.read`): who changed what at which branch, newest first.
 * The server keeps it to the branches where the user holds the permission; a Global holder also sees company records
 * (menu, ingredients, recipes). Filters live in the address and are applied on the server, with the cursor footer.
 */
@Component({
  selector: 'vs-operations-audit-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    NzButtonModule,
    NzTableModule,
    NzTagModule,
    AuditFilters,
    CursorFooter,
    DateTime,
    PageHeader,
    QueryState,
    SortHeader,
    EmptyState,
    TableScroll,
  ],
  template: `
    <vs-page-header
      title="Nhật ký vận hành"
      description="Thay đổi chi nhánh, thực đơn, kho, ca, đơn và thu tiền tại các chi nhánh bạn được xem. Không ghi mật khẩu, mã xác thực hay ghi chú tự do."
    />
    <vs-audit-filters [state]="audit" [count]="count()">
      <div vsFilter class="space-y-1">
        <label for="audit-branch" class="block text-label-md text-muted">Chi nhánh</label>
        <select
          id="audit-branch"
          class="vs-native-select w-full"
          [ngModel]="branchCode()"
          (ngModelChange)="audit.apply({ branch: $event })"
        >
          <option value="">{{ everywhere() ? 'Mọi chi nhánh và dữ liệu chung' : 'Mọi chi nhánh được xem' }}</option>
          @if (branchCode() && !branchId()) {
            <option [value]="branchCode()">{{ unknownBranch() ? 'Không tìm thấy chi nhánh' : 'Đang tìm chi nhánh…' }}</option>
          }
          @for (b of branchOptions(); track b.id) {
            <option [value]="b.code">{{ b.code }} · {{ b.name }}{{ b.active ? '' : ' (ngừng hoạt động)' }}</option>
          }
        </select>
      </div>
      <div vsFilter class="space-y-1">
        <label for="audit-outcome" class="block text-label-md text-muted">Kết quả</label>
        <select #outcome id="audit-outcome" class="vs-native-select w-full" (change)="audit.apply({ outcome: outcome.value })">
          <option value="">Tất cả</option>
          <option value="succeeded" [selected]="outcomeFilter() === 'succeeded'">Thành công</option>
          <option value="denied" [selected]="outcomeFilter() === 'denied'">Bị từ chối</option>
        </select>
      </div>
    </vs-audit-filters>
    @if (unknownBranch()) {
      <vs-empty-state
        title="Không tìm thấy chi nhánh"
        description="Chi nhánh này không tồn tại hoặc bạn không được xem nhật ký của chi nhánh."
      />
    } @else if (!audit.problem()) {
      <vs-query-state [query]="list()" [skeleton]="{ columns: 6, rows: 8 }">
        <ng-template>
          <div class="overflow-hidden rounded-md border border-border bg-surface">
            <vs-table-scroll>
              <nz-table
                #table
                class="block min-w-180"
                [nzData]="rows()"
                [nzFrontPagination]="false"
                [nzShowPagination]="false"
                [nzNoResult]="empty"
                nzSize="middle"
              >
                <caption class="sr-only">
                  Nhật ký vận hành
                </caption>
                <thead>
                  <tr>
                    <th vsSort="occurred_at" fallback="-occurred_at" [sort]="audit.sort()" (sortChange)="audit.go({ sort: $event })">
                      Thời điểm
                    </th>
                    <th>Hành động</th>
                    <th>Chi nhánh</th>
                    <th>Người thực hiện</th>
                    <th>Chi tiết</th>
                    <th><span class="sr-only">Thao tác</span></th>
                  </tr>
                </thead>
                <tbody>
                  @for (row of table.data; track row.id) {
                    <!-- Closed, a record takes two lines from 1024 px: each cell cuts its text there, and opening it shows the whole. -->
                    @let open = opened().has(row.id);
                    <tr class="align-top">
                      <td><vs-date-time [value]="row.occurredAt" [timeZone]="timeZone" /></td>
                      <td>
                        <div class="text-label-lg lg:whitespace-nowrap">{{ row.action }}</div>
                        <div class="flex items-start gap-1">
                          @if (row.refused) {
                            <nz-tag nzColor="error">Bị từ chối</nz-tag>
                          }
                          @if (row.name) {
                            <div class="text-body-sm leading-5 text-muted" [class.line-clamp-1]="!open">{{ row.name }}</div>
                          }
                        </div>
                      </td>
                      <td><div [class.line-clamp-2]="!open">{{ row.branch }}</div></td>
                      <td><div [class.line-clamp-2]="!open">{{ row.actor }}</div></td>
                      <td [id]="'audit-detail-' + row.id">
                        @if (open && row.fields.length === 0) {
                          <p class="m-0 text-body-sm leading-5 text-muted">Không có thông tin nào khác.</p>
                        } @else if (open) {
                          <dl class="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-body-sm">
                            @for (field of row.fields; track $index) {
                              <dt class="text-muted">{{ field.label }}</dt>
                              <dd class="m-0 tabular-nums">{{ field.value }}</dd>
                            }
                          </dl>
                        } @else {
                          <p class="m-0 line-clamp-2 text-body-sm leading-5 tabular-nums">
                            @for (field of row.summary; track $index) {
                              <span class="text-muted">{{ field.label }}:</span> {{ field.value }}{{ $last ? '' : '; ' }}
                            }
                          </p>
                        }
                      </td>
                      <td class="text-right">
                        <button
                          nz-button
                          nzType="link"
                          nzSize="small"
                          type="button"
                          class="-mt-1.5"
                          [attr.aria-expanded]="open"
                          [attr.aria-controls]="'audit-detail-' + row.id"
                          [attr.aria-label]="(open ? 'Thu gọn: ' : 'Chi tiết: ') + row.label"
                          (click)="toggle(row.id)"
                        >
                          {{ open ? 'Thu gọn' : 'Chi tiết' }}
                        </button>
                      </td>
                    </tr>
                  }
                </tbody>
              </nz-table>
            </vs-table-scroll>
            <ng-template #empty
              ><vs-empty-state title="Không có bản ghi nào" description="Thử bỏ bớt bộ lọc hoặc chọn khoảng ngày khác."
            /></ng-template>
            <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
          </div>
        </ng-template>
      </vs-query-state>
    }
  `,
})
export class OperationalAuditPage {
  private readonly currentUser = inject(CurrentUser)
  protected readonly audit = injectAuditFilters(OPERATIONS_AUDIT)
  protected readonly pageSize = signal(25)
  protected readonly timeZone = BUSINESS_TIME_ZONE

  private readonly branches = injectBranches()
  private readonly reach = computed(() => this.currentUser.branchesWith(P.operationsAuditRead))
  protected readonly everywhere = computed(() => this.reach() === 'all')
  /** The branches whose records the user may read. */
  protected readonly branchOptions = computed(() => {
    const reach = this.reach()
    return this.branches.branches().filter((b) => reach === 'all' || reach.has(b.id))
  })
  /** The branch the address names, whatever it is: one that cannot be found never widens the list to every branch. */
  protected readonly branchCode = computed(() => this.audit.param('branch').trim().toUpperCase())
  protected readonly outcomeFilter = computed(() => optionalEnum(OUTCOMES, this.audit.param('outcome')) ?? '')
  protected readonly branchId = computed(() => this.branchOptions().find((b) => b.code === this.branchCode())?.id)
  /** The branches are known and the one in the address is not among those the user may read. */
  protected readonly unknownBranch = computed(() => !!this.branchCode() && !!this.branches.query.data() && !this.branchId())

  // Nothing is asked of the server until the branch in the address is found.
  protected readonly pages = injectCursorPages(() => {
    if (this.audit.problem() || (this.branchCode() && !this.branchId())) return null
    const input = {
      ...this.audit.request(),
      actorKind: ACTOR_KINDS[this.audit.value().who],
      branchId: this.branchId() ?? '',
      outcome: this.outcomeFilter(),
      pageSize: this.pageSize(),
    }
    return {
      method: OperationalAuditService.method.listOperationalAudit,
      input: (pageToken: string) => ({ ...input, pageToken }),
      nextPageToken: (page: { nextPageToken: string }) => page.nextPageToken,
    }
  })
  /** What the page waits for: the branches while one is looked up (or could not be), then the records. */
  protected readonly list = computed(() => (this.branchCode() && !this.branches.query.data() ? this.branches.query : this.pages))
  protected readonly rows = computed(() => (this.pages.page()?.records ?? []).map((record) => this.rowOf(record)))
  /** The records opened to their whole detail. */
  protected readonly opened = signal<ReadonlySet<string>>(new Set())
  protected readonly count = computed(() => (this.pages.page() ? `${String(this.rows().length)} bản ghi trên trang này` : ''))
  /** What the page's identifiers are called now; the server sends them with the records. */
  private readonly names = computed(() => this.pages.page()?.names ?? {})

  protected toggle(id: string): void {
    this.opened.update((opened) => (opened.has(id) ? new Set([...opened].filter((other) => other !== id)) : new Set([...opened, id])))
  }

  private rowOf(record: OperationalAuditRecord) {
    const action = actionLabel(record.action)
    const name = this.resourceName(record)
    const branch = this.branchLabel(record.branchId)
    const note = record.note ? [{ label: 'Ghi chú', value: record.note }] : []
    // A branch's own records name it in the branch column.
    const object = name || branch
    return {
      id: record.id,
      occurredAt: record.occurredAt,
      action,
      name,
      label: [action, object].join(', '),
      branch,
      actor: record.actorName || (record.actorId ? 'Không rõ người dùng' : 'Hệ thống'),
      refused: !!record.outcome && record.outcome !== 'succeeded',
      summary: [...detailSummary(record.detailJson, this.names(), object, record.resourceId), ...note],
      fields: [...detailFields(record.detailJson, this.names(), object, record.resourceId), ...note],
    }
  }

  private branchLabel(branchId: string): string {
    if (!branchId) return 'Dữ liệu chung'
    const branch = this.branches.branches().find((b) => b.id === branchId)
    return branch ? `${branch.code} · ${branch.name}` : 'Không rõ chi nhánh'
  }

  /** What the record is about, by name; a branch's own records name it in the branch column already. */
  private resourceName(record: { resourceType: string; resourceId: string }): string {
    return record.resourceType === 'operations.branch' ? '' : (this.names()[record.resourceId] ?? '')
  }
}
