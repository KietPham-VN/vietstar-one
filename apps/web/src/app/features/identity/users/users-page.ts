import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { LucidePlus, LucideSearch, LucideX } from '@lucide/angular'
import { UserStatus } from '@vietstar/api-client/identity'
import { UserService } from '@vietstar/api-client/identity/users'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzSelectModule } from 'ng-zorro-antd/select'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { cursorPagesFor } from '../../../core/forms/cursor-pages'
import { USER_STATUS_FILTER_KEYS, USER_STATUS_FILTERS, userStatusColor, userStatusLabel } from '../../../core/identity/labels'
import { P } from '../../../core/identity/permissions'
import { injectInfiniteQuery } from '../../../core/query/query'
import { definedOnly, optionalEnum, optionalString } from '../../../core/routing/search-params'
import { Can } from '../../../shared/ui/can'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'

@Component({
  selector: 'vs-users-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucidePlus,
    LucideSearch,
    LucideX,
    NzButtonModule,
    NzInputModule,
    NzSelectModule,
    NzTableModule,
    NzTagModule,
    Can,
    CursorFooter,
    DateTime,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header title="Người dùng" description="Quản lý tài khoản nhân viên. Hệ thống không cho phép tự đăng ký.">
      <a vsActions *vsCan="P.usersCreate" nz-button nzType="primary" routerLink="/admin/users/new"
        ><svg lucidePlus class="size-4"></svg>Thêm người dùng</a
      >
    </vs-page-header>

    <form role="search" (submit)="$event.preventDefault(); apply()">
      <div class="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface p-2">
        <label for="users-search" class="sr-only">Tìm theo tên đăng nhập, email hoặc tên hiển thị</label>
        <input
          nz-input
          id="users-search"
          type="search"
          class="min-w-56 flex-1"
          placeholder="Tìm theo tên đăng nhập, email hoặc tên hiển thị"
          [ngModel]="draftQ()"
          (ngModelChange)="draftQ.set($event)"
          name="q"
        />
        <label for="users-status" class="sr-only">Lọc theo trạng thái</label>
        <nz-select
          nzId="users-status"
          class="w-48"
          [ngModel]="statusFilter() ?? ''"
          (ngModelChange)="apply({ status: $event })"
          name="status"
        >
          <nz-option nzValue="" nzLabel="Trạng thái: Tất cả" />
          @for (key of statusKeys; track key) {
            <nz-option [nzValue]="key" [nzLabel]="statusLabel(statusFilters[key])" />
          }
        </nz-select>
        <button nz-button type="submit"><svg lucideSearch class="size-4"></svg>Tìm kiếm</button>
        @if (search() || statusFilter()) {
          <a nz-button nzType="text" routerLink="/admin/users"><svg lucideX class="size-4"></svg>Xóa bộ lọc</a>
        }
        @if (users.data()) {
          <span class="ml-auto px-2 text-body-sm text-muted tabular-nums">{{ rows().length }} người dùng trên trang này</span>
        }
      </div>
    </form>

    <vs-query-state [query]="users" [skeleton]="{ columns: 5 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
            <caption class="sr-only">
              Người dùng
            </caption>
            <thead>
              <tr>
                <th>Người dùng</th>
                <th>Email</th>
                <th>Trạng thái</th>
                <th>Ngày tạo</th>
                <th>Cập nhật lần cuối</th>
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
                          class="block truncate text-label-lg text-foreground hover:text-primary hover:underline"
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
                </tr>
              }
            </tbody>
          </nz-table>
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
  protected readonly search = computed(() => optionalString(this.q(), 100)?.trim() || undefined)
  protected readonly statusFilter = computed(() => optionalEnum(USER_STATUS_FILTER_KEYS, this.status()))
  protected readonly draftQ = linkedSignal(() => this.search() ?? '')
  protected readonly pageSize = signal(25)
  protected readonly statusKeys = USER_STATUS_FILTER_KEYS
  protected readonly statusFilters = USER_STATUS_FILTERS
  protected readonly statusLabel = userStatusLabel
  protected readonly statusColor = userStatusColor

  protected readonly users = injectInfiniteQuery(() => {
    const status = this.statusFilter()
    return {
      method: UserService.method.listUsers,
      input: {
        pageSize: this.pageSize(),
        pageToken: '',
        search: this.search() ?? '',
        status: status ? USER_STATUS_FILTERS[status] : UserStatus.UNSPECIFIED,
      },
      pageParamKey: 'pageToken',
      getNextPageParam: (last) => last.nextPageToken || undefined,
    }
  })
  protected readonly pages = cursorPagesFor(this.users, () => [this.search(), this.statusFilter(), this.pageSize()])
  protected readonly rows = computed(() => this.pages.page()?.users ?? [])

  protected initials(name: string): string {
    return (
      name
        .split(/\s+/)
        .filter(Boolean)
        .slice(-2)
        .map((part) => part[0]?.toUpperCase())
        .join('') || '?'
    )
  }

  protected apply(change: { status?: string } = {}): void {
    const status = 'status' in change ? optionalEnum(USER_STATUS_FILTER_KEYS, change.status) : this.statusFilter()
    void this.router.navigate(['/admin/users'], { queryParams: definedOnly({ q: this.draftQ().trim() || undefined, status }) })
  }
}
