import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { formatVnd } from '../../../core/operations/values'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { injectMenuCommand } from './menu-command'

/** The sold-out tag of an item or a modifier at a branch. */
@Component({
  selector: 'vs-sold-out-tag',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTagModule],
  host: { class: 'inline-flex' },
  template: `<nz-tag [nzColor]="soldOut() ? 'warning' : 'success'">{{ soldOut() ? 'Hết hàng' : 'Còn hàng' }}</nz-tag>`,
})
export class SoldOutTag {
  readonly soldOut = input.required<boolean>()
}

/**
 * The modifiers offered with the items a branch sells (ListBranchModifierGroups), a page of groups at a time, with
 * their sold-out marks there (SetBranchModifierSoldOut). A sold-out modifier is shown disabled at the POS and refused
 * when a line is added.
 */
@Component({
  selector: 'vs-branch-modifiers-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, NzTableModule, ErrorAlert, CursorFooter, Panel, QueryState, EmptyState, SoldOutTag, TableScroll],
  template: `
    <vs-panel title="Tùy chọn tại chi nhánh" description="Tùy chọn hết hàng không chọn được tại POS của chi nhánh.">
      @if (command.mutation.error()) {
        <vs-error-alert class="block px-4 pt-3" [error]="command.mutation.error()" />
      }
      <vs-query-state [query]="pages" [compact]="true" [skeleton]="{ columns: 4, rows: 3 }">
        <ng-template>
          <vs-table-scroll>
            <nz-table
              #table
              class="block min-w-140"
              [nzData]="rows()"
              [nzFrontPagination]="false"
              [nzShowPagination]="false"
              [nzNoResult]="none"
              nzSize="middle"
            >
              <caption class="sr-only">
                Tùy chọn tại chi nhánh
              </caption>
              <thead>
                <tr>
                  <th>Nhóm</th>
                  <th>Tùy chọn</th>
                  <th class="text-right">Giá (VND)</th>
                  <th>Tại chi nhánh</th>
                </tr>
              </thead>
              <tbody>
                @for (row of table.data; track row.id) {
                  <tr>
                    <td>{{ row.group }}</td>
                    <td class="text-label-lg">{{ row.name }}</td>
                    <td class="text-right tabular-nums">{{ vnd(row.priceVnd) }}</td>
                    <td>
                      <div class="flex flex-wrap items-center gap-2">
                        <vs-sold-out-tag [soldOut]="row.soldOut" />
                        @if (canManage()) {
                          <button
                            nz-button
                            nzSize="small"
                            type="button"
                            [disabled]="pending() !== null && pending() !== row.id"
                            [nzLoading]="pending() === row.id"
                            (click)="toggle(row.id, !row.soldOut)"
                          >
                            {{ row.soldOut ? 'Có hàng lại' : 'Báo hết hàng' }}<span class="sr-only"> {{ row.name }}</span>
                          </button>
                        }
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </nz-table>
          </vs-table-scroll>
          <ng-template #none><vs-empty-state title="Các món đang bán chưa có tùy chọn nào" /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="groupCount()" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </ng-template>
      </vs-query-state>
    </vs-panel>
  `,
})
export class BranchModifiersPanel {
  readonly branchId = input.required<string>()
  readonly canManage = input(false)
  protected readonly vnd = formatVnd
  protected readonly command = injectMenuCommand(MenuService.method.setBranchModifierSoldOut)
  protected readonly pending = signal<string | null>(null)

  protected readonly pageSize = signal(25)
  protected readonly pages = injectCursorPages(() => ({
    method: MenuService.method.listBranchModifierGroups,
    input: (pageToken) => ({ branchId: this.branchId(), pageSize: this.pageSize(), pageToken }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  /** A page holds groups; the table shows a row per modifier, all active, with the branch's mark. */
  private readonly groups = computed(() => this.pages.page()?.modifierGroups ?? [])
  protected readonly groupCount = computed(() => this.groups().length)
  protected readonly rows = computed(() =>
    this.groups().flatMap((group) =>
      group.modifiers.map((modifier) => ({
        id: modifier.modifierId,
        group: group.name,
        name: modifier.name,
        priceVnd: modifier.priceVnd,
        soldOut: modifier.soldOut,
      })),
    ),
  )

  protected async toggle(modifierId: string, soldOut: boolean): Promise<void> {
    if (this.pending() !== null) return
    this.pending.set(modifierId)
    try {
      const done = soldOut ? 'Đã báo hết hàng tùy chọn.' : 'Tùy chọn đã có hàng lại.'
      await this.command.run({ branchId: this.branchId(), modifierId, soldOut }, done)
    } finally {
      this.pending.set(null)
    }
  }
}
