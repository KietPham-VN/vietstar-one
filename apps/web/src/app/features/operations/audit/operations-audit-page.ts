import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { LucideX } from '@lucide/angular'
import { OperationalAuditService } from '@vietstar/api-client/operations/audit'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { P } from '../../../core/identity/permissions'
import { injectCursorPages } from '../../../core/query/query'
import { optionalString } from '../../../core/routing/search-params'
import { CurrentUser } from '../../../core/session/current-user'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { injectBranches } from '../shared/operations-data'
import { actionLabel, detailFields, OPERATIONS_ACTIONS } from './audit-detail'

const PAGE_SIZE = 50
const DAY = /^\d{4}-\d{2}-\d{2}$/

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
    RouterLink,
    LucideX,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    NzTagModule,
    CursorFooter,
    DateTime,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header
      title="Nhật ký vận hành"
      description="Thay đổi chi nhánh, thực đơn, kho, ca, đơn và thu tiền tại các chi nhánh bạn được xem. Không ghi mật khẩu, mã xác thực hay ghi chú tự do."
    />
    <div
      class="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-border bg-surface p-2"
      role="search"
      aria-label="Lọc nhật ký"
    >
      <span class="flex items-center gap-2">
        <label for="audit-branch" class="text-label-md text-muted">Chi nhánh</label>
        <select id="audit-branch" class="vs-native-select w-56" [ngModel]="branchCode()" (ngModelChange)="go({ branch: $event })">
          <option value="">{{ everywhere() ? 'Mọi chi nhánh và dữ liệu chung' : 'Mọi chi nhánh được xem' }}</option>
          @for (b of branchOptions(); track b.id) {
            <option [value]="b.code">{{ b.code }} · {{ b.name }}{{ b.active ? '' : ' (ngừng hoạt động)' }}</option>
          }
        </select>
      </span>
      <span class="flex items-center gap-2">
        <label for="audit-action" class="text-label-md text-muted">Hành động</label>
        <select id="audit-action" class="vs-native-select w-56" [ngModel]="actionFilter()" (ngModelChange)="go({ action: $event })">
          <option value="">Tất cả</option>
          @for (a of actions; track a.action) {
            <option [value]="a.action">{{ a.label }}</option>
          }
        </select>
      </span>
      <span class="flex items-center gap-2">
        <label for="audit-from" class="text-label-md text-muted">Từ ngày</label>
        <input
          nz-input
          id="audit-from"
          type="date"
          class="w-44"
          [max]="toDay()"
          [ngModel]="fromDay()"
          (ngModelChange)="go({ from: $event })"
        />
      </span>
      <span class="flex items-center gap-2">
        <label for="audit-to" class="text-label-md text-muted">Đến ngày</label>
        <input nz-input id="audit-to" type="date" class="w-44" [min]="fromDay()" [ngModel]="toDay()" (ngModelChange)="go({ to: $event })" />
      </span>
      @if (filtered()) {
        <a nz-button nzType="text" routerLink="/operations/audit"><svg lucideX class="size-4" aria-hidden="true"></svg>Xóa bộ lọc</a>
      }
    </div>
    @if (unknownBranch()) {
      <vs-empty-state
        title="Không tìm thấy chi nhánh"
        description="Chi nhánh này không tồn tại hoặc bạn không được xem nhật ký của chi nhánh."
      />
    } @else {
      <vs-query-state [query]="pages" [skeleton]="{ columns: 5, rows: 8 }">
        <ng-template>
          <div class="overflow-hidden rounded-md border border-border bg-surface">
            <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
              <caption class="sr-only">
                Nhật ký vận hành
              </caption>
              <thead>
                <tr>
                  <th>Thời điểm</th>
                  <th>Hành động</th>
                  <th>Chi nhánh</th>
                  <th>Người thực hiện</th>
                  <th>Chi tiết</th>
                </tr>
              </thead>
              <tbody>
                @for (record of table.data; track record.id) {
                  <tr>
                    <td><vs-date-time [value]="record.occurredAt" /></td>
                    <td>
                      <div class="text-label-lg">{{ actionLabel(record.action) }}</div>
                      @if (resourceName(record); as name) {
                        <div class="text-body-sm text-muted">{{ name }}</div>
                      }
                      @if (record.outcome && record.outcome !== 'succeeded') {
                        <nz-tag nzColor="error">Bị từ chối</nz-tag>
                      }
                    </td>
                    <td>{{ branchLabel(record.branchId) }}</td>
                    <td>{{ record.actorName || (record.actorId ? 'Không rõ người dùng' : 'Hệ thống') }}</td>
                    <td>
                      <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-body-sm">
                        @for (field of detailFields(record.detailJson, names()); track $index) {
                          <dt class="text-muted">{{ field.label }}</dt>
                          <dd class="tabular-nums">{{ field.value }}</dd>
                        }
                      </dl>
                      @if (record.note) {
                        <p class="text-body-sm text-muted">{{ record.note }}</p>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </nz-table>
            <ng-template #empty
              ><vs-empty-state title="Không có bản ghi nào" description="Thử bỏ bớt bộ lọc hoặc chọn khoảng ngày khác."
            /></ng-template>
            <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize" [sizable]="false" />
          </div>
        </ng-template>
      </vs-query-state>
    }
  `,
})
export class OperationalAuditPage {
  private readonly router = inject(Router)
  private readonly currentUser = inject(CurrentUser)
  /** Address filters: a branch code, an action and business dates (YYYY-MM-DD). */
  readonly branch = input<string>()
  readonly action = input<string>()
  readonly from = input<string>()
  readonly to = input<string>()

  protected readonly actions = OPERATIONS_ACTIONS
  protected readonly actionLabel = actionLabel
  protected readonly detailFields = detailFields
  protected readonly pageSize = PAGE_SIZE

  private readonly branches = injectBranches()
  private readonly reach = computed(() => this.currentUser.branchesWith(P.operationsAuditRead))
  protected readonly everywhere = computed(() => this.reach() === 'all')
  /** The branches whose records the user may read. */
  protected readonly branchOptions = computed(() => {
    const reach = this.reach()
    return this.branches.branches().filter((b) => reach === 'all' || reach.has(b.id))
  })
  protected readonly branchCode = computed(() => optionalString(this.branch(), 10)?.toUpperCase() ?? '')
  protected readonly actionFilter = computed(() => {
    const action = optionalString(this.action(), 100) ?? ''
    return OPERATIONS_ACTIONS.some((a) => a.action === action) ? action : ''
  })
  protected readonly fromDay = computed(() => (DAY.test(this.from() ?? '') ? (this.from() ?? '') : ''))
  protected readonly toDay = computed(() => (DAY.test(this.to() ?? '') ? (this.to() ?? '') : ''))
  protected readonly filtered = computed(() => !!(this.branchCode() || this.actionFilter() || this.fromDay() || this.toDay()))
  private readonly branchId = computed(() => this.branchOptions().find((b) => b.code === this.branchCode())?.id)
  /** A branch in the address that the user cannot read (or that does not exist): nothing is asked of the server. */
  protected readonly unknownBranch = computed(() => !!this.branchCode() && !this.branches.query.isPending() && !this.branchId())

  // While the address names a branch the user cannot read, the page shows the empty state instead of these records.
  protected readonly pages = injectCursorPages(() => {
    const input = {
      branchId: this.branchId() ?? '',
      action: this.actionFilter(),
      fromDate: this.fromDay(),
      toDate: this.toDay() && this.fromDay() > this.toDay() ? this.fromDay() : this.toDay(),
    }
    return {
      method: OperationalAuditService.method.listOperationalAudit,
      input: (pageToken: string) => ({ ...input, pageSize: PAGE_SIZE, pageToken }),
      nextPageToken: (page: { nextPageToken: string }) => page.nextPageToken,
    }
  })
  protected readonly rows = computed(() => this.pages.page()?.records ?? [])
  /** What the page's identifiers are called now; the server sends them with the records. */
  protected readonly names = computed(() => this.pages.page()?.names ?? {})

  protected branchLabel(branchId: string): string {
    if (!branchId) return 'Dữ liệu chung'
    const branch = this.branches.branches().find((b) => b.id === branchId)
    return branch ? `${branch.code} · ${branch.name}` : 'Không rõ chi nhánh'
  }

  /** What the record is about, by name; a branch's own records name it in the branch column already. */
  protected resourceName(record: { resourceType: string; resourceId: string }): string {
    return record.resourceType === 'operations.branch' ? '' : (this.names()[record.resourceId] ?? '')
  }

  protected go(change: { branch?: string; action?: string; from?: string; to?: string }): void {
    const next = { branch: this.branchCode(), action: this.actionFilter(), from: this.fromDay(), to: this.toDay(), ...change }
    const queryParams = Object.fromEntries(Object.entries(next).filter(([, value]) => !!value))
    void this.router.navigate(['/operations/audit'], { queryParams })
  }
}
