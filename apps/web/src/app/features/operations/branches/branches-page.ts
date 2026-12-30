import { ChangeDetectionStrategy, Component } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucidePlus } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { P } from '../../../core/identity/permissions'
import { Can } from '../../../shared/ui/can'
import { DetailLink } from '../../../shared/ui/detail-link'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { injectBranches } from '../shared/operations-data'

/** The company's branches (ListBranches returns them all: a short list, no paging). */
@Component({
  selector: 'vs-branches-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    LucidePlus,
    NzButtonModule,
    NzTableModule,
    NzTagModule,
    Can,
    DetailLink,
    PageHeader,
    QueryState,
    EmptyState,
    TableScroll,
  ],
  template: `
    <vs-page-header title="Chi nhánh" description="Chi nhánh của chuỗi và thực đơn bán tại từng chi nhánh.">
      <a vsActions *vsCan="P.branchesManage" nz-button nzType="primary" routerLink="/operations/branches/new"
        ><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm chi nhánh</a
      >
    </vs-page-header>
    <vs-query-state [query]="data.query" [skeleton]="{ columns: 5 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <vs-table-scroll>
            <nz-table
              #table
              class="block min-w-180"
              [nzData]="data.branches()"
              [nzFrontPagination]="false"
              [nzShowPagination]="false"
              [nzNoResult]="empty"
              nzSize="middle"
            >
              <caption class="sr-only">
                Chi nhánh
              </caption>
              <thead>
                <tr>
                  <th>Mã</th>
                  <th>Tên chi nhánh</th>
                  <th>Địa chỉ</th>
                  <th>Trạng thái</th>
                  <th><span class="sr-only">Thao tác</span></th>
                </tr>
              </thead>
              <tbody>
                @for (branch of table.data; track branch.id) {
                  <tr>
                    <td>
                      <a
                        [routerLink]="['/operations/branches', branch.code]"
                        class="font-mono text-mono-sm whitespace-nowrap text-primary hover:underline"
                        >{{ branch.code }}</a
                      >
                    </td>
                    <td class="text-label-lg">{{ branch.name }}</td>
                    <td>{{ branch.address }}</td>
                    <td>
                      <nz-tag [nzColor]="branch.active ? 'success' : 'default'">{{
                        branch.active ? 'Đang hoạt động' : 'Ngừng hoạt động'
                      }}</nz-tag>
                    </td>
                    <td class="text-right"><vs-detail-link [link]="['/operations/branches', branch.code]" [name]="branch.name" /></td>
                  </tr>
                }
              </tbody>
            </nz-table>
          </vs-table-scroll>
          <ng-template #empty
            ><vs-empty-state title="Chưa có chi nhánh nào" description="Thêm chi nhánh đầu tiên để bắt đầu bán hàng."
          /></ng-template>
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class BranchesPage {
  protected readonly P = P
  protected readonly data = injectBranches()
}
