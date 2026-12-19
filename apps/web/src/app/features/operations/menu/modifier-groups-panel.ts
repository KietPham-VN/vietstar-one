import { ChangeDetectionStrategy, Component, input } from '@angular/core'
import { RouterLink } from '@angular/router'
import type { ModifierGroup } from '@vietstar/api-client/operations/menu'
import { NzTableModule } from 'ng-zorro-antd/table'
import { formatVnd } from '../../../core/operations/values'
import { Panel } from '../../../shared/ui/page-header'
import { EmptyState } from '../../../shared/ui/states'
import { MenuStatus } from './status-toggle'

/** How many modifiers of a group a line takes, in words. */
export function selectionRule(min: number, max: number): string {
  if (min === max) return `Chọn đúng ${max}`
  return min === 0 ? `Không bắt buộc, tối đa ${max}` : `Chọn ${min} đến ${max}`
}

/** The company's modifier groups (GetMenu), with their limits, modifiers and prices; inactive ones are tagged. */
@Component({
  selector: 'vs-modifier-groups-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzTableModule, Panel, EmptyState, MenuStatus],
  template: `
    <vs-panel title="Nhóm tùy chọn" description="Topping, mức đá và các lựa chọn khác; giá tùy chọn được cộng vào đơn giá của món.">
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
                <a class="text-primary hover:underline" [routerLink]="['/operations/menu/modifier-groups', group.id]">{{ group.name }}</a>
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
    </vs-panel>
  `,
})
export class ModifierGroupsPanel {
  readonly groups = input.required<readonly ModifierGroup[]>()
  protected readonly vnd = formatVnd
  protected readonly rule = selectionRule
}
