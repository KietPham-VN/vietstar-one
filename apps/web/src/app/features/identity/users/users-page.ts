import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { LucidePlus, LucideSearch } from '@lucide/angular'
import { UserStatus } from '@vietstar/api-client/identity'
import { UserService } from '@vietstar/api-client/identity/users'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { initials } from '../../../core/format/format'
import { USER_STATUS_FILTER_KEYS, USER_STATUS_FILTERS, userStatusColor, userStatusLabel } from '../../../core/identity/labels'
import { P } from '../../../core/identity/permissions'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { definedOnly, optionalEnum, optionalString } from '../../../core/routing/search-params'
import { Can } from '../../../shared/ui/can'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DetailLink } from '../../../shared/ui/detail-link'
import { DateTime } from '../../../shared/ui/form-field'
import { Hint } from '../../../shared/ui/hint'
import { ListStatus } from '../../../shared/ui/list-status'
import { MoreFilters } from '../../../shared/ui/more-filters'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { type SortColumn, SortHeader, sortOf } from '../../../shared/ui/sort'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'

const COLUMNS: readonly SortColumn[] = [
  { key: 'display_name', label: 'Tên hiển thị' },
  { key: 'created_at', label: 'Ngày tạo' },
  { key: 'updated_at', label: 'Cập nhật lần cuối' },
]

@Component({
  selector: 'vs-users-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucidePlus,
    LucideSearch,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    NzTagModule,
    Can,
    CursorFooter,
    DateTime,
    DetailLink,
    Hint,
    ListStatus,
    MoreFilters,
    PageHeader,
    QueryState,
    SortHeader,
    EmptyState,
    TableScroll,
  ],
  template: `
    <vs-page-header title="Người dùng" description="Quản lý tài khoản nhân viên. Hệ thống không cho phép tự đăng ký.">
      <a vsActions *vsCan="P.usersCreate" nz-button nzType="primary" routerLink="/admin/users/new"
        ><svg lucidePlus class="size-4"></svg>Thêm người dùng</a
      >
    </vs-page-header>

    <form role="search" (submit)="$event.preventDefault(); apply()">
      <div class="mb-3 space-y-2 rounded-md border border-border bg-surface p-3">
        <div class="flex flex-wrap items-end gap-3">
          <div class="min-w-56 flex-1 space-y-1">
            <label for="users-search" class="block text-label-md text-muted">Tìm người dùng</label>
            <input
              nz-input
              id="users-search"
              type="search"
              maxlength="100"
              placeholder="Tên hoặc email"
              [ngModel]="draftQ()"
              (ngModelChange)="draftQ.set($event)"
              name="q"
            />
          </div>
          <vs-more-filters [count]="statusFilter() ? 1 : 0">
            <div class="space-y-1">
              <label for="users-status" class="block text-label-md text-muted">Trạng thái</label>
              <select
                id="users-status"
                class="vs-native-select w-full sm:w-48"
                [ngModel]="statusFilter() ?? ''"
                (ngModelChange)="apply({ status: $event })"
                name="status"
              >
                <option value="">Tất cả</option>
                @for (key of statusKeys; track key) {
                  <option [value]="key">{{ statusLabel(statusFilters[key]) }}</option>
                }
              </select>
            </div>
          </vs-more-filters>
          <button nz-button type="submit"><svg lucideSearch class="size-4" aria-hidden="true"></svg>Tìm kiếm</button>
        </div>
        <vs-list-status
          [count]="pages.page() ? rows().length + ' người dùng trên trang này' : ''"
          [filtered]="!!(search() || statusFilter())"
          [columns]="columns"
          [sort]="order()"
          (sortChange)="apply({ sort: $event })"
          (cleared)="clear()"
        />
      </div>
    </form>

    <vs-query-state [query]="pages" [skeleton]="{ columns: 6 }">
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
                Người dùng
              </caption>
              <thead>
                <tr>
                  <th vsSort="display_name" [sort]="order()" (sortChange)="apply({ sort: $event })">Người dùng</th>
                  <th>Email</th>
                  <th>Trạng thái</th>
                  <th vsSort="created_at" [sort]="order()" (sortChange)="apply({ sort: $event })">Ngày tạo</th>
                  <th vsSort="updated_at" [sort]="order()" (sortChange)="apply({ sort: $event })">Cập nhật lần cuối</th>
                  <th><span class="sr-only">Thao tác</span></th>
                </tr>
              </thead>
              <tbody>
                @for (user of table.data; track user.id) {
                  <tr>
                    <td>
                      <div class="flex items-center gap-3">
                        <span
                          aria-hidden="true"
                          class="inline-flex size-8 shrink-0 items-center justify-center rounded-sm bg-primary text-label-md text-on-primary"
                          >{{ initials(user.displayName || user.username) }}</span
                        >
                        <div class="min-w-0">
                          <a
                            [routerLink]="['/admin/users', user.id]"
                            vsHint
                            class="block truncate text-label-lg text-primary hover:underline"
                            >{{ user.displayName || user.username }}</a
                          >
                          <code class="font-mono text-mono-sm text-muted">{{ user.username }}</code>
                        </div>
                      </div>
                    </td>
                    <td class="text-muted">{{ user.email }}</td>
                    <td><nz-tag [nzColor]="statusColor(user.status)">{{ statusLabel(user.status) }}</nz-tag></td>
                    <td><vs-date-time [value]="user.createdAt" /></td>
                    <td><vs-date-time [value]="user.updatedAt" /></td>
                    <td class="text-right">
                      <vs-detail-link [link]="['/admin/users', user.id]" [name]="user.displayName || user.username" />
                    </td>
                  </tr>
                }
              </tbody>
            </nz-table>
          </vs-table-scroll>
          <ng-template #empty><vs-empty-state title="Không tìm thấy người dùng nào." /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class UsersPage {
  private readonly router = inject(Router)
  protected readonly P = P
  readonly q = input<string>()
  readonly status = input<string>()
  readonly sort = input<string>()
  protected readonly search = computed(() => optionalString(this.q(), 100)?.trim() || undefined)
  protected readonly statusFilter = computed(() => optionalEnum(USER_STATUS_FILTER_KEYS, this.status()))
  protected readonly columns = COLUMNS
  protected readonly order = computed(() => sortOf(COLUMNS, this.sort()))
  protected readonly draftQ = linkedSignal(() => this.search() ?? '')
  protected readonly pageSize = signal(25)
  protected readonly statusKeys = USER_STATUS_FILTER_KEYS
  protected readonly statusFilters = USER_STATUS_FILTERS
  protected readonly statusLabel = userStatusLabel
  protected readonly statusColor = userStatusColor

  protected readonly pages = injectCursorPages(() => ({
    method: UserService.method.listUsers,
    input: (pageToken) => {
      const status = this.statusFilter()
      return {
        pageSize: this.pageSize(),
        pageToken,
        search: this.search() ?? '',
        status: status ? USER_STATUS_FILTERS[status] : UserStatus.UNSPECIFIED,
        sort: this.order(),
      }
    },
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly rows = computed(() => this.pages.page()?.users ?? [])

  protected readonly initials = initials

  protected apply(change: { status?: string; sort?: string } = {}): void {
    const status = 'status' in change ? optionalEnum(USER_STATUS_FILTER_KEYS, change.status) : this.statusFilter()
    const sort = change.sort ?? this.order()
    void this.router.navigate(['/admin/users'], { queryParams: definedOnly({ q: this.draftQ().trim() || undefined, status, sort }) })
  }

  /** Drops the filters and keeps the order. */
  protected clear(): void {
    this.draftQ.set('')
    this.apply({ status: '' })
  }
}
