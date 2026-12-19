import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzTableModule } from 'ng-zorro-antd/table'
import { formatVnd } from '../../../core/operations/values'
import { injectCursorPages } from '../../../core/query/query'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { MenuStatus } from './status-toggle'

/** How many modifiers of a group a line takes, in words. */
export function selectionRule(min: number, max: number): string {
  if (min === max) return `Chọn đúng ${max}`
  return min === 0 ? `Không bắt buộc, tối đa ${max}` : `Chọn ${min} đến ${max}`
}

/**
 * The company's modifier groups (ListModifierGroups) by name, a page at a time, with their limits, modifiers and prices;
 * inactive ones are tagged.
 */
@Component({
  selector: 'vs-modifier-groups-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzTableModule, CursorFooter, Panel, QueryState, EmptyState, MenuStatus],
  template: `
    <vs-panel title="Nhóm tùy chọn" description="Topping, mức đá và các lựa chọn khác; giá tùy chọn được cộng vào đơn giá của món.">
      <vs-query-state [query]="pages" [compact]="true" [skeleton]="{ columns: 4, rows: 3 }">
        <ng-template>
          <nz-table #table [nzData]="groups()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="none" nzSize="middle">
            <caption class="sr-only">
              Nhóm tùy chọn
            </caption>
            <thead>
              <tr>
                <th>Nhóm</th>
                <th>Số lựa chọn</th>
                <th>Tùy chọn (VND)</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              @for (group of table.data; track group.id) {
                <tr>
                  <td class="text-label-lg">
                    <a class="text-primary hover:underline" [routerLink]="['/operations/menu/modifier-groups', group.id]">{{
                      group.name
                    }}</a>
                  </td>
                  <td>{{ rule(group.minSelected, group.maxSelected) }}</td>
                  <td class="tabular-nums">
                    @for (modifier of group.modifiers; track modifier.id; let last = $last) {
                      <span [class.text-muted]="!modifier.active"
                        >{{ modifier.name }} {{ vnd(modifier.priceVnd) }}{{ modifier.active ? '' : ' (ngừng bán)' }}</span
                      >{{ last ? '' : ' · ' }}
                    }
                  </td>
                  <td><vs-menu-status [active]="group.active" /></td>
                </tr>
              }
            </tbody>
          </nz-table>
          <ng-template #none><vs-empty-state title="Chưa có nhóm tùy chọn nào" /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="groups().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </ng-template>
      </vs-query-state>
    </vs-panel>
  `,
})
export class ModifierGroupsPanel {
  protected readonly pageSize = signal(25)
  protected readonly pages = injectCursorPages(() => ({
    method: MenuService.method.listModifierGroups,
    input: (pageToken) => ({ pageSize: this.pageSize(), pageToken }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly groups = computed(() => this.pages.page()?.modifierGroups ?? [])
  protected readonly vnd = formatVnd
  protected readonly rule = selectionRule
}
