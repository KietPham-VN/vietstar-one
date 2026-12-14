import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core'
import type { Permission } from '@vietstar/api-client/identity'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { NzTableModule } from 'ng-zorro-antd/table'
import { actionLabel, buildMatrix, groupLabel, groupRows, toggleCodes } from './permission-catalog'

/**
 * Groups × actions grid derived from the catalog (`identity.users.read` →
 * row "identity.users", column "read"). Each checkbox is labelled with its
 * permission code; a cell without a code is not applicable.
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
            @for (action of matrix().actions; track action) {
              <th class="text-center">{{ actionLabel(action) }}</th>
            }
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
                    <code class="font-mono text-mono-sm text-muted">{{ row.group }}</code>
                  </div>
                </div>
              </td>
              @for (action of matrix().actions; track action) {
                <td class="text-center">
                  @if (cell(row.group, action); as code) {
                    <label
                      nz-checkbox
                      [title]="descriptions().get(code) ? code + ' — ' + descriptions().get(code) : code"
                      [nzChecked]="selected().has(code)"
                      [nzDisabled]="readOnly()"
                      (nzCheckedChange)="toggle([code], $event)"
                      ><span class="sr-only">{{ code }}</span></label
                    >
                  } @else {
                    <span aria-hidden="true" class="text-faint">—</span>
                  }
                </td>
              }
            </tr>
          }
        </tbody>
      </nz-table>
    </div>
    @if (extra().length > 0) {
      <div class="space-y-2 border-t border-border px-4 py-3">
        <p class="text-label-sm text-muted uppercase">Mã quyền khác</p>
        <ul class="flex flex-wrap gap-4">
          @for (code of extra(); track code) {
            <li>
              <label nz-checkbox [nzChecked]="selected().has(code)" [nzDisabled]="readOnly()" (nzCheckedChange)="toggle([code], $event)"
                ><code class="font-mono text-mono-sm">{{ code }}</code></label
              >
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
  protected readonly groupLabel = groupLabel
  protected readonly matrix = computed(() => buildMatrix(this.permissions().map((p) => p.code)))
  protected readonly descriptions = computed(() => new Map(this.permissions().map((p) => [p.code, p.description])))
  protected readonly selected = computed(() => new Set(this.value()))
  protected readonly rows = computed(() => groupRows(this.matrix(), this.selected()))

  protected cell(group: string, action: string): string | undefined {
    return this.matrix().cells.get(`${group}|${action}`)
  }

  protected toggle(codes: readonly string[], on: boolean): void {
    this.valueChange.emit(toggleCodes(this.value(), codes, on))
  }
}
