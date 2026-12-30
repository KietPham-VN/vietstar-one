import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { MenuService, type ModifierGroup } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { P } from '../../../core/identity/permissions'
import { TakenValue } from '../../../core/forms/taken-value'
import { injectQuery } from '../../../core/query/query'
import { showRecordName } from '../../../core/routing/record-name'
import { CurrentUser } from '../../../core/session/current-user'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { describedBy, FormFieldFrame } from '../../../shared/ui/form-field'
import { BackLink } from '../../../shared/ui/back-link'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { PanelPlaceholder } from '../../../shared/ui/panel-placeholder'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { textError } from '../shared/validation'
import { injectDraftBaseline, injectMenuCommand, MENU_ERRORS, NAME_TAKEN } from './menu-command'
import { type PricedRow, pricedRowErrors, PricedRows, rowChanges, rowsFrom } from './priced-rows'
import { MenuStatus, StatusToggle } from './status-toggle'

/** The server's limits (ModifierGroupRules): 1 to 30 modifiers, at most 10 chosen. */
export const MAX_MODIFIERS = 30
const MAX_SELECTED = 10

export interface GroupDraft {
  name: string
  min: string
  max: string
  modifiers: PricedRow[]
}

function draftOf(group: ModifierGroup): GroupDraft {
  return { name: group.name, min: String(group.minSelected), max: String(group.maxSelected), modifiers: rowsFrom(group.modifiers) }
}

/** A whole number of choices typed in a field, or null. */
function choices(text: string): number | null {
  return /^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : null
}

/**
 * The problems of a modifier group draft, by field: 0 ≤ minimum ≤ maximum, 1 ≤ maximum ≤ 10, a minimum the modifiers
 * on sale can reach, and named, priced modifiers.
 */
export function modifierGroupErrors(draft: GroupDraft): Record<string, string> {
  const errors: Record<string, string> = {}
  const name = textError(draft.name, 60)
  if (name) errors['name'] = name
  const min = choices(draft.min)
  const max = choices(draft.max)
  const active = draft.modifiers.filter((modifier) => modifier.active).length
  if (max === null || max < 1 || max > MAX_SELECTED) errors['max'] = 'Nhập số từ 1 đến 10.'
  if (min === null || min > MAX_SELECTED) errors['min'] = 'Nhập số từ 0 đến 10.'
  else if (max !== null && min > max) errors['min'] = 'Số tối thiểu không được lớn hơn số tối đa.'
  else if (min > active) errors['min'] = 'Số tối thiểu lớn hơn số tùy chọn đang bán.'
  const modifiers = pricedRowErrors(draft.modifiers, { prefix: 'modifier', nameMax: 60, named: true, duplicate: 'Tên tùy chọn bị trùng.' })
  return { ...errors, ...modifiers }
}

/**
 * A modifier group of the company menu (US-POS-008): its name, how many modifiers a line takes (minimum and maximum)
 * and its modifiers with prices added to the line's unit price. `/operations/menu/modifier-groups/new` creates one
 * (CreateModifierGroup); with an id it is edited (UpdateModifierGroup) and stopped or resumed (SetModifierGroupActive).
 */
@Component({
  selector: 'vs-modifier-group-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    NzButtonModule,
    NzInputModule,
    ChangedElsewhereAlert,
    ErrorAlert,
    FormFieldFrame,
    BackLink,
    PageHeader,
    Panel,
    PanelPlaceholder,
    QueryState,
    EmptyState,
    MenuStatus,
    PricedRows,
    StatusToggle,
  ],
  template: `
    <vs-back-link to="/operations/menu" label="Thực đơn" />
    <vs-page-header
      [title]="group()?.name ?? (groupId() ? 'Chi tiết nhóm tùy chọn' : 'Thêm nhóm tùy chọn')"
      description="Tùy chọn như topping hay mức đá. Giá của tùy chọn được cộng vào đơn giá của món; thu ngân chọn trong khoảng tối thiểu đến tối đa."
    >
      @if (group(); as current) {
        <vs-menu-status vsMeta [active]="current.active" />
      }
    </vs-page-header>
    <vs-query-state [query]="menu" [loading]="shape" loadingLabel="Đang tải nhóm tùy chọn…">
      <ng-template>
        @if (groupId() && !group()) {
          <vs-empty-state title="Không tìm thấy nhóm tùy chọn" description="Nhóm này không có trong thực đơn chung." />
        } @else {
          <div class="grid items-start gap-4 lg:grid-cols-[1fr_360px]">
            <vs-panel title="Thông tin nhóm">
              <form novalidate (submit)="$event.preventDefault(); save()">
                <fieldset class="space-y-4 p-4" [disabled]="!canManage() || saving()">
                  <legend class="sr-only">Thông tin nhóm</legend>
                  <vs-changed-elsewhere-alert [baseline]="baseline" />
                  @if (command().mutation.error()) {
                    <vs-error-alert [error]="command().mutation.error()" [overrides]="errorTexts" />
                  }
                  <div class="grid gap-4 sm:grid-cols-4">
                    <vs-form-field class="sm:col-span-2" label="Tên nhóm" for="group-name" [required]="true" [error]="shown()['name']">
                      <input
                        nz-input
                        id="group-name"
                        name="name"
                        autocomplete="off"
                        maxlength="60"
                        [ngModel]="draft().name"
                        (ngModelChange)="patch({ name: $event })"
                        [attr.aria-invalid]="!!shown()['name']"
                        [attr.aria-describedby]="describedBy('group-name', shown()['name'])"
                      />
                    </vs-form-field>
                    @for (limit of limits; track limit.field) {
                      <vs-form-field [label]="limit.label" [for]="'group-' + limit.field" [required]="true" [error]="shown()[limit.field]">
                        <input
                          nz-input
                          [id]="'group-' + limit.field"
                          [name]="limit.field"
                          inputmode="numeric"
                          autocomplete="off"
                          class="tabular-nums"
                          [ngModel]="draft()[limit.field]"
                          (ngModelChange)="patch(limit.field === 'min' ? { min: $event } : { max: $event })"
                          [attr.aria-invalid]="!!shown()[limit.field]"
                          [attr.aria-describedby]="describedBy('group-' + limit.field, shown()[limit.field])"
                        />
                      </vs-form-field>
                    }
                  </div>
                  <fieldset class="space-y-3">
                    <legend class="text-label-lg text-foreground">Tùy chọn và giá</legend>
                    <vs-priced-rows
                      prefix="modifier"
                      noun="tùy chọn"
                      [nameMax]="60"
                      [maxRows]="maxModifiers"
                      [disabled]="!canManage() || saving()"
                      [errors]="shown()"
                      [rows]="draft().modifiers"
                      (rowsChange)="patch({ modifiers: $event })"
                    />
                  </fieldset>
                </fieldset>
                @if (canManage()) {
                  <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
                    <a nz-button routerLink="/operations/menu">Hủy</a>
                    <button nz-button nzType="primary" type="submit" [disabled]="!dirty()" [nzLoading]="saving()">
                      {{ group() ? 'Lưu thay đổi' : 'Thêm nhóm' }}
                    </button>
                  </div>
                }
              </form>
            </vs-panel>
            @if (group(); as current) {
              @if (canManage()) {
                <vs-panel title="Trạng thái">
                  <div class="space-y-3 p-4">
                    <p class="text-body-md text-muted">Nhóm ngừng bán thì không còn hiện khi thêm món tại POS. Đơn đã bán giữ nguyên.</p>
                    <vs-status-toggle
                      [active]="current.active"
                      [subject]="'nhóm ' + current.name"
                      stopping="Nhóm không còn hiện khi thêm món tại POS. Có thể bán lại sau."
                      resuming="Nhóm hiện lại khi thêm các món có nhóm này tại POS."
                      [state]="setActive.mutation"
                      [apply]="applyStatus"
                    />
                  </div>
                </vs-panel>
              }
            }
          </div>
        }
      </ng-template>
    </vs-query-state>
    <ng-template #shape>
      <div class="grid items-start gap-4 lg:grid-cols-[1fr_360px]">
        <vs-panel-placeholder [fields]="4" layout="sm:grid-cols-4" />
        @if (canManage()) {
          <vs-panel-placeholder [fields]="1" />
        }
      </div>
    </ng-template>
  `,
})
export class ModifierGroupPage {
  private readonly router = inject(Router)
  private readonly currentUser = inject(CurrentUser)
  /** Absent on `/operations/menu/modifier-groups/new`. */
  readonly groupId = input<string>()
  protected readonly describedBy = describedBy
  protected readonly errorTexts = MENU_ERRORS
  protected readonly maxModifiers = MAX_MODIFIERS
  protected readonly limits = [
    { field: 'min', label: 'Chọn tối thiểu' },
    { field: 'max', label: 'Chọn tối đa' },
  ] as const
  protected readonly canManage = computed(() => this.currentUser.can(P.menuManage))
  /** The group's menu; a new group is an empty form, which waits for nothing. */
  protected readonly menu = injectQuery(() => (this.groupId() ? { method: MenuService.method.getMenu, input: {} } : null))
  protected readonly group = computed(() => {
    const id = this.groupId()
    return id ? this.menu.data()?.modifierGroups.find((group) => group.id === id) : undefined
  })
  private readonly create = injectMenuCommand(MenuService.method.createModifierGroup)
  private readonly update = injectMenuCommand(MenuService.method.updateModifierGroup)
  protected readonly command = computed(() => (this.groupId() ? this.update : this.create))
  protected readonly setActive = injectMenuCommand(MenuService.method.setModifierGroupActive)

  protected readonly draft = signal<GroupDraft>({
    name: '',
    min: '0',
    max: '1',
    modifiers: [{ key: 0, name: '', price: '0', active: true }],
  })
  protected readonly saving = signal(false)
  protected readonly baseline = injectDraftBaseline(this.draft, () => {
    const group = this.group()
    return group && { values: draftOf(group), version: group.version }
  })
  private readonly submitted = signal(false)
  private readonly errors = computed(() => modifierGroupErrors(this.draft()))
  private readonly focusMistake = injectFocusMistake()
  private readonly nameTaken = new TakenValue(() => this.draft().name, NAME_TAKEN)
  protected readonly shown = computed<Record<string, string>>(() => {
    const taken = this.nameTaken.error()
    return { ...(taken && { name: taken }), ...(this.submitted() && this.errors()) }
  })
  /** A new group can always be sent; an edited one against the values last accepted. */
  protected readonly dirty = computed(() => !this.group() || this.baseline.dirty())

  constructor() {
    // What a new group starts from; the group being edited replaces it once it is read.
    this.baseline.sync(this.draft(), 0n)
    showRecordName(() => this.group()?.name)
  }

  protected readonly applyStatus = async (active: boolean): Promise<boolean> => {
    const group = this.group()
    if (!group) return false
    const done = active ? 'Đã bán lại nhóm tùy chọn.' : 'Đã ngừng bán nhóm tùy chọn.'
    return !!(await this.setActive.run({ groupId: group.id, active, expectedVersion: group.version }, done))
  }

  protected patch(change: Partial<GroupDraft>): void {
    this.draft.update((draft) => ({ ...draft, ...change }))
  }

  protected async save(): Promise<void> {
    this.submitted.set(true)
    if (this.saving()) return
    if (Object.keys(this.errors()).length > 0) {
      this.focusMistake()
      return
    }
    const draft = this.draft()
    const values = { name: draft.name.trim(), minSelected: Number(draft.min.trim()), maxSelected: Number(draft.max.trim()) }
    const modifiers = rowChanges(draft.modifiers)
    const group = this.group()
    this.saving.set(true)
    try {
      if (group) {
        const input = { groupId: group.id, ...values, modifiers, expectedVersion: this.baseline.version() }
        const response = await this.update.run(input, 'Đã lưu nhóm tùy chọn.')
        if (response?.group) {
          this.baseline.accept(draftOf(response.group), response.group.version)
          this.submitted.set(false)
        }
      } else {
        const input = { ...values, modifiers: modifiers.map(({ name, priceVnd }) => ({ name, priceVnd })) }
        if (await this.create.run(input, 'Đã thêm nhóm tùy chọn.')) {
          this.baseline.accept(draft, 0n)
          await this.router.navigate(['/operations/menu'])
        }
      }
    } finally {
      this.saving.set(false)
    }
    this.nameTaken.settle(this.command().mutation, draft.name)
    this.focusMistake()
  }
}
