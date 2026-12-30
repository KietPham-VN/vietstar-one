import { ChangeDetectionStrategy, Component, computed } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { LucideLock, LucidePlus } from '@lucide/angular'
import { type Role, RoleService } from '@vietstar/api-client/identity/roles'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { matchesText } from '../../../core/format/search-text'
import { roleDescriptionLabel, roleNameLabel } from '../../../core/identity/labels'
import { P } from '../../../core/identity/permissions'
import { injectQuery } from '../../../core/query/query'
import { injectUrlState } from '../../../core/routing/url-state'
import { Can } from '../../../shared/ui/can'
import { DetailLink } from '../../../shared/ui/detail-link'
import { ListStatus } from '../../../shared/ui/list-status'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { type SortColumn, SortHeader, sortKey, sortOf } from '../../../shared/ui/sort'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'

const COLUMNS: readonly SortColumn[] = [
  { key: 'name', label: 'Tên' },
  { key: 'permissions', label: 'Số quyền' },
]

@Component({
  selector: 'vs-roles-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucideLock,
    LucidePlus,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    NzTagModule,
    Can,
    DetailLink,
    ListStatus,
    PageHeader,
    QueryState,
    SortHeader,
    EmptyState,
    TableScroll,
  ],
  template: `
    <vs-page-header title="Vai trò" description="Nhóm các quyền để gán cho người dùng.">
      <a vsActions *vsCan="P.rolesCreate" nz-button nzType="primary" routerLink="/admin/roles/new"
        ><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm vai trò</a
      >
    </vs-page-header>
    <div class="mb-3 space-y-2 rounded-md border border-border bg-surface p-3" role="search">
      <div class="max-w-sm space-y-1">
        <label for="roles-filter" class="block text-label-md text-muted">Tìm vai trò</label>
        <input
          nz-input
          id="roles-filter"
          type="search"
          placeholder="Tên hoặc mô tả"
          [ngModel]="filter()"
          (ngModelChange)="url.go({ q: $event }, { replaceUrl: true })"
        />
      </div>
      <vs-list-status
        [count]="count()"
        [filtered]="!!filter()"
        [columns]="columns"
        [sort]="order()"
        (sortChange)="url.go({ sort: $event })"
        (cleared)="url.go({ q: '' })"
      />
    </div>
    <vs-query-state [query]="roles" [skeleton]="{ columns: 4 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <vs-table-scroll>
            <nz-table
              #table
              class="block min-w-140"
              [nzData]="rows()"
              [nzFrontPagination]="false"
              [nzShowPagination]="false"
              [nzNoResult]="empty"
              nzSize="middle"
            >
              <caption class="sr-only">
                Vai trò
              </caption>
              <thead>
                <tr>
                  <th vsSort="name" [sort]="order()" (sortChange)="url.go({ sort: $event })">Tên</th>
                  <th vsSort="permissions" class="text-right" [sort]="order()" (sortChange)="url.go({ sort: $event })">Số quyền</th>
                  <th>Loại</th>
                  <th><span class="sr-only">Thao tác</span></th>
                </tr>
              </thead>
              <tbody>
                @for (role of table.data; track role.id) {
                  <tr>
                    <td>
                      <div class="min-w-0">
                        <a [routerLink]="['/admin/roles', role.id]" class="text-label-lg text-primary hover:underline">{{
                          roleName(role.name)
                        }}</a>
                        @if (description(role); as text) {
                          <p class="max-w-xl text-body-sm break-words text-muted">{{ text }}</p>
                        }
                      </div>
                    </td>
                    <td class="text-right tabular-nums">{{ role.permissionCodes.length }}</td>
                    <td>
                      @if (role.system) {
                        <nz-tag nzColor="blue"><svg lucideLock class="mr-1 inline size-3" aria-hidden="true"></svg>Vai trò hệ thống</nz-tag>
                      } @else {
                        <nz-tag>Tùy chỉnh</nz-tag>
                      }
                    </td>
                    <td class="text-right"><vs-detail-link [link]="['/admin/roles', role.id]" [name]="roleName(role.name)" /></td>
                  </tr>
                }
              </tbody>
            </nz-table>
          </vs-table-scroll>
          <ng-template #empty><vs-empty-state [title]="filter() ? 'Không có vai trò phù hợp.' : 'Chưa có vai trò nào.'" /></ng-template>
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class RolesPage {
  protected readonly P = P
  protected readonly columns = COLUMNS
  protected readonly roleName = roleNameLabel
  protected readonly description = roleDescriptionLabel
  protected readonly url = injectUrlState()
  protected readonly roles = injectQuery(() => ({ method: RoleService.method.listRoles, input: {} }))
  protected readonly filter = computed(() => this.url.param('q'))
  protected readonly order = computed(() => sortOf(COLUMNS, this.url.param('sort')))
  private readonly all = computed(() => this.roles.data()?.roles ?? [])
  /** The server sends every role, so they are filtered and ordered here; without an order, as it sent them. */
  protected readonly rows = computed(() => {
    const found = this.all().filter((role) => matchesText(`${roleNameLabel(role.name)} ${roleDescriptionLabel(role)}`, this.filter()))
    const order = this.order()
    if (!order) return found
    const byName = (a: Role, b: Role) => roleNameLabel(a.name).localeCompare(roleNameLabel(b.name), 'vi') || a.id.localeCompare(b.id)
    const byCount = (a: Role, b: Role) => a.permissionCodes.length - b.permissionCodes.length || byName(a, b)
    const compare = sortKey(order) === 'name' ? byName : byCount
    return found.toSorted(order.startsWith('-') ? (a, b) => compare(b, a) : compare)
  })
  protected readonly count = computed(() => {
    if (!this.roles.data()) return ''
    const [shown, total] = [String(this.rows().length), String(this.all().length)]
    return this.filter() ? `${shown} trong tổng số ${total} vai trò` : `Tổng số ${total} vai trò`
  })
}
