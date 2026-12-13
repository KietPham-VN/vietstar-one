import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { LucideChevronRight, LucideLock, LucidePlus } from '@lucide/angular'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { P } from '../../../core/identity/permissions'
import { injectQuery } from '../../../core/query/query'
import { Can } from '../../../shared/ui/can'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'

@Component({
  selector: 'vs-roles-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucideChevronRight,
    LucideLock,
    LucidePlus,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    NzTagModule,
    Can,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header title="Vai trò" description="Nhóm các quyền để gán cho người dùng.">
      <a vsActions *vsCan="P.rolesCreate" nz-button nzType="primary" routerLink="/admin/roles/new"
        ><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm vai trò</a
      >
    </vs-page-header>
    <div class="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface p-2" role="search">
      <label for="roles-filter" class="sr-only">Tìm kiếm</label>
      <input
        nz-input
        id="roles-filter"
        type="search"
        class="max-w-sm"
        placeholder="Tìm kiếm"
        [ngModel]="filter()"
        (ngModelChange)="filter.set($event)"
      />
      @if (roles.data()) {
        <span class="ml-auto px-2 text-body-sm text-muted tabular-nums">{{ rows().length }}/{{ all().length }}</span>
      }
    </div>
    <vs-query-state [query]="roles" [skeleton]="{ columns: 3 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
            <caption class="sr-only">
              Vai trò
            </caption>
            <thead>
              <tr>
                <th>Tên</th>
                <th class="text-right">Số quyền</th>
                <th>Loại</th>
                <th class="w-10 text-right"><span class="sr-only">Thao tác</span></th>
              </tr>
            </thead>
            <tbody>
              @for (role of table.data; track role.id) {
                <tr>
                  <td>
                    <div class="min-w-0">
                      <a
                        [routerLink]="['/admin/roles', role.id]"
                        class="text-label-lg text-foreground hover:text-primary hover:underline"
                        >{{ role.name }}</a
                      >
                      @if (role.description) {
                        <p class="max-w-xl truncate text-body-sm text-muted">{{ role.description }}</p>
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
                  <td class="text-right"><svg lucideChevronRight class="ml-auto size-4 text-faint" aria-hidden="true"></svg></td>
                </tr>
              }
            </tbody>
          </nz-table>
          <ng-template #empty><vs-empty-state title="Chưa có vai trò nào." /></ng-template>
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class RolesPage {
  protected readonly P = P
  protected readonly roles = injectQuery(() => ({ method: RoleService.method.listRoles, input: {} }))
  protected readonly filter = signal('')
  protected readonly all = computed(() => this.roles.data()?.roles ?? [])
  protected readonly rows = computed(() => {
    const needle = this.filter().trim().toLowerCase()
    return needle ? this.all().filter((r) => `${r.name} ${r.description}`.toLowerCase().includes(needle)) : this.all()
  })
}
