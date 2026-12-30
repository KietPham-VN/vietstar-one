import { BreakpointObserver } from '@angular/cdk/layout'
import { NgTemplateOutlet } from '@angular/common'
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  output,
  viewChildren,
} from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import type { Permission } from '@vietstar/api-client/identity'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { NzTableModule } from 'ng-zorro-antd/table'
import { map } from 'rxjs'
import { permissionLabel } from '../../../core/identity/permissions'
import { Hint } from '../../../shared/ui/hint'
import { actionLabel, actionName, buildMatrix, CRUD_ACTIONS, groupLabel, groupName, groupRows, toggleCodes } from './permission-catalog'

/**
 * One row per group of the catalog (`identity.users.read` → row "identity.users"): the checkbox of the whole group in
 * the first column, set apart from a column for each of read, create, update and delete and one last column with the
 * group's other actions by name. Each checkbox is named by its group and action; an action the group does not have is
 * a dash. The selection count and the column labels stay below the staff top bar while the matrix scrolls: the table
 * fits its width from 768 px, because a horizontally scrolling box around it would keep its header from sticking to
 * the window. Below that each group is a list of its labelled actions.
 */
@Component({
  selector: 'vs-permission-matrix',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, NzCheckboxModule, NzTableModule, Hint],
  // A focused checkbox is scrolled clear of the top bar, the count and the column labels.
  host: { class: 'block [&_input]:scroll-mt-36 [&_input]:scroll-mb-4' },
  template: `
    <div
      class="sticky top-topbar z-20 flex h-table-header items-center justify-between gap-4 border-b border-border bg-surface px-4"
      data-testid="matrix-summary"
    >
      <p class="text-label-lg text-foreground tabular-nums">
        Đã chọn {{ value().length }}/{{ permissions().length + extra().length }} quyền
      </p>
      @if (!narrow()) {
        <p class="text-body-sm text-muted">Dấu — : nhóm không có thao tác này</p>
      }
    </div>

    <ng-template #groupBox let-row>
      <label
        #groupLabelElement
        nz-checkbox
        class="vs-checkbox-only"
        [attr.data-partial]="row.state === 'indeterminate' ? '' : null"
        [nzChecked]="row.state === true"
        [nzIndeterminate]="row.state === 'indeterminate'"
        [nzDisabled]="readOnly()"
        (nzCheckedChange)="toggle(row.codes, row.state !== true)"
        ><span class="sr-only">{{ groupName(row) }}</span></label
      >
    </ng-template>
    <ng-template #groupTitle let-row>
      <span class="block text-label-lg text-foreground">{{ groupLabel(row.group) }}</span>
      <span class="block text-body-sm font-normal text-muted tabular-nums" aria-hidden="true"
        >{{ row.held }}/{{ row.codes.length }} quyền</span
      >
    </ng-template>
    <!-- The visible action label ends the accessible name; in a CRUD column the header shows it instead. -->
    <ng-template #actionBox let-code let-group="group" let-action="action" let-labelled="labelled">
      <label
        nz-checkbox
        [class.vs-checkbox-only]="!labelled"
        [vsHint]="permissionLabel(code)"
        [nzChecked]="selected().has(code)"
        [nzDisabled]="readOnly()"
        (nzCheckedChange)="toggle([code], $event)"
      >
        @if (labelled) {<span class="sr-only">{{ groupLabel(group) }}: </span>{{ actionLabel(action) }}} @else {<span class="sr-only">{{
            actionName(group, action)
          }}</span>}
      </label>
    </ng-template>

    @if (narrow()) {
      <ul class="list-none divide-y divide-border p-0" aria-label="Ma trận phân quyền">
        @for (row of rows(); track row.group) {
          <li>
            <div class="flex items-center gap-2 bg-surface-subtle px-4 py-2">
              <ng-container [ngTemplateOutlet]="groupBox" [ngTemplateOutletContext]="{ $implicit: row }" />
              <div class="min-w-0"><ng-container [ngTemplateOutlet]="groupTitle" [ngTemplateOutletContext]="{ $implicit: row }" /></div>
            </div>
            <ul class="flex list-none flex-wrap gap-x-5 gap-y-2 px-4 py-3" [attr.aria-label]="'Thao tác của nhóm ' + groupLabel(row.group)">
              @for (item of row.actions; track item.code) {
                <li>
                  <ng-container
                    [ngTemplateOutlet]="actionBox"
                    [ngTemplateOutletContext]="{ $implicit: item.code, group: row.group, action: item.action, labelled: true }"
                  />
                </li>
              }
            </ul>
          </li>
        }
      </ul>
    } @else {
      <nz-table nzTemplateMode nzSize="middle">
        <caption class="sr-only">
          Ma trận phân quyền
        </caption>
        <thead>
          <tr>
            <th scope="col" class="sticky top-22 z-10 w-52 border-r border-r-border-strong">Nhóm quyền (chọn cả nhóm)</th>
            @for (action of crudActions; track action) {
              <th scope="col" class="sticky top-22 z-10 w-16 text-center">{{ actionLabel(action) }}</th>
            }
            <th scope="col" class="sticky top-22 z-10">Thao tác khác</th>
          </tr>
        </thead>
        <tbody>
          @for (row of rows(); track row.group) {
            <tr>
              <td class="border-r border-r-border-strong bg-surface-subtle">
                <div class="flex items-center gap-2">
                  <ng-container [ngTemplateOutlet]="groupBox" [ngTemplateOutletContext]="{ $implicit: row }" />
                  <div class="min-w-0"><ng-container [ngTemplateOutlet]="groupTitle" [ngTemplateOutletContext]="{ $implicit: row }" /></div>
                </div>
              </td>
              @for (action of crudActions; track action) {
                <td class="text-center">
                  @if (cell(row.group, action); as code) {
                    <ng-container
                      [ngTemplateOutlet]="actionBox"
                      [ngTemplateOutletContext]="{ $implicit: code, group: row.group, action, labelled: false }"
                    />
                  } @else {
                    <span class="text-muted" aria-hidden="true">—</span
                    ><span class="sr-only">Nhóm {{ groupLabel(row.group) }} không có thao tác {{ actionLabel(action) }}</span>
                  }
                </td>
              }
              <td>
                @if (row.others.length > 0) {
                  <ul class="flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
                    @for (other of row.others; track other.code) {
                      <li>
                        <ng-container
                          [ngTemplateOutlet]="actionBox"
                          [ngTemplateOutletContext]="{ $implicit: other.code, group: row.group, action: other.action, labelled: true }"
                        />
                      </li>
                    }
                  </ul>
                } @else {
                  <span class="text-muted" aria-hidden="true">—</span
                  ><span class="sr-only">Nhóm {{ groupLabel(row.group) }} không có thao tác khác</span>
                }
              </td>
            </tr>
          }
        </tbody>
      </nz-table>
    }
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
  protected readonly actionName = actionName
  protected readonly crudActions = CRUD_ACTIONS
  protected readonly groupLabel = groupLabel
  protected readonly groupName = groupName
  protected readonly matrix = computed(() => buildMatrix(this.permissions().map((p) => p.code)))
  protected readonly permissionLabel = permissionLabel
  protected readonly selected = computed(() => new Set(this.value()))
  protected readonly rows = computed(() => groupRows(this.matrix(), this.selected()))
  /** Below Tailwind's `md`, where the columns no longer fit (also a 1363 px window at 200 % zoom). */
  protected readonly narrow = toSignal(
    inject(BreakpointObserver)
      .observe('(max-width: 767.98px)')
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  )
  private readonly groupLabels = viewChildren<string, ElementRef<HTMLElement>>('groupLabelElement', { read: ElementRef })

  constructor() {
    // NG-ZORRO only draws the partial state; assistive technology reads it ("mixed") from the native property.
    afterRenderEffect(() => {
      this.rows()
      for (const { nativeElement: label } of this.groupLabels()) {
        const box = label.querySelector('input')
        if (box) box.indeterminate = 'partial' in label.dataset
      }
    })
  }

  protected cell(group: string, action: string): string | undefined {
    return this.matrix().cells.get(`${group}|${action}`)
  }

  protected toggle(codes: readonly string[], on: boolean): void {
    this.valueChange.emit(toggleCodes(this.value(), codes, on))
  }
}
