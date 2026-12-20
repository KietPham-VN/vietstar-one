import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core'
import type { Permission } from '@vietstar/api-client/identity'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { NzTableModule } from 'ng-zorro-antd/table'
import { permissionLabel } from '../../../core/identity/permissions'
import { actionLabel, buildMatrix, CRUD_ACTIONS, groupLabel, groupRows, toggleCodes } from './permission-catalog'

/**
 * One row per group of the catalog (`identity.users.read` → row
 * "identity.users"), with a column for each of read, create, update and
 * delete and one last column listing the group's other actions by name.
 * Each checkbox is labelled with its permission; a cell without a code
 * shows a disabled, unchecked box.
 */
@Component({
  selector: 'vs-permission-matrix',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzCheckboxModule, NzTableModule],
  template: `
    <div class="overflow-x-auto">
      <nz-table nzTemplateMode nzSize="middle">
        <caption class="sr-only">
          Ma trận phân quyền
        </caption>
        <thead>
          <tr>
            <th class="min-w-56">Nhóm quyền</th>
            @for (action of crudActions; track action) {
              <th class="w-20 text-center">{{ actionLabel(action) }}</th>
            }
            <th class="min-w-64">Thao tác khác</th>
          </tr>
        </thead>
        <tbody>
          @for (row of rows(); track row.group) {
            <tr>
              <td>
                <div class="flex items-center gap-3">
                  <label
                    nz-checkbox
                    [nzChecked]="row.state === true"
                    [nzIndeterminate]="row.state === 'indeterminate'"
                    [nzDisabled]="readOnly()"
                    (nzCheckedChange)="toggle(row.codes, row.state !== true)"
                    ><span class="sr-only">Chọn tất cả quyền của nhóm {{ groupLabel(row.group) }}</span></label
                  >
                  <div class="min-w-0">
                    <p class="text-label-lg text-foreground">{{ groupLabel(row.group) }}</p>
                  </div>
                </div>
              </td>
              @for (action of crudActions; track action) {
                <td class="text-center">
                  @if (cell(row.group, action); as code) {
                    <label
                      nz-checkbox
                      [title]="permissionLabel(code)"
                      [nzChecked]="selected().has(code)"
                      [nzDisabled]="readOnly()"
                      (nzCheckedChange)="toggle([code], $event)"
                      ><span class="sr-only">{{ permissionLabel(code) }}</span></label
                    >
                  } @else {
                    <label nz-checkbox nzDisabled title="Nhóm này không có thao tác này" [nzChecked]="false"
                      ><span class="sr-only">Nhóm {{ groupLabel(row.group) }} không có quyền {{ actionLabel(action) }}</span></label
                    >
                  }
                </td>
              }
              <td>
                @if (row.others.length > 0) {
                  <ul class="flex flex-wrap gap-x-4 gap-y-1">
                    @for (other of row.others; track other.code) {
                      <li>
                        <label
                          nz-checkbox
                          [title]="permissionLabel(other.code)"
                          [nzChecked]="selected().has(other.code)"
                          [nzDisabled]="readOnly()"
                          (nzCheckedChange)="toggle([other.code], $event)"
                          >{{ actionLabel(other.action) }}<span class="sr-only">: {{ permissionLabel(other.code) }}</span></label
                        >
                      </li>
                    }
                  </ul>
                }
              </td>
            </tr>
          }
        </tbody>
      </nz-table>
    </div>
    @if (extra().length > 0) {
      <div class="space-y-2 border-t border-border px-4 py-3">
        <p class="text-label-sm text-muted uppercase">Quyền khác</p>
        <ul class="flex flex-wrap gap-4">
          @for (code of extra(); track code) {
            <li>
              <label nz-checkbox [nzChecked]="selected().has(code)" [nzDisabled]="readOnly()" (nzCheckedChange)="toggle([code], $event)">{{
                permissionLabel(code)
              }}</label>
            </li>
          }
        </ul>
      </div>
    }
  `,
})
export class PermissionMatrix {
  readonly permissions = input.required<readonly Permission[]>()
  /** Codes on the role that the catalog does not list. */
  readonly extra = input.required<readonly string[]>()
  readonly value = input.required<readonly string[]>()
  readonly readOnly = input(false)
  readonly valueChange = output<string[]>()
  protected readonly actionLabel = actionLabel
  protected readonly crudActions = CRUD_ACTIONS
  protected readonly groupLabel = groupLabel
  protected readonly matrix = computed(() => buildMatrix(this.permissions().map((p) => p.code)))
  protected readonly permissionLabel = permissionLabel
  protected readonly selected = computed(() => new Set(this.value()))
  protected readonly rows = computed(() => groupRows(this.matrix(), this.selected()))

  protected cell(group: string, action: string): string | undefined {
    return this.matrix().cells.get(`${group}|${action}`)
  }

  protected toggle(codes: readonly string[], on: boolean): void {
    this.valueChange.emit(toggleCodes(this.value(), codes, on))
  }
}
