import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, type Signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { LucideSearch } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzSelectModule } from 'ng-zorro-antd/select'
import { matchesOption, matchesText } from '../../core/format/search-text'
import { optionalEnum, optionalString } from '../../core/routing/search-params'
import { injectUrlState, type UrlState } from '../../core/routing/url-state'
import { DayRange, dayRangeProblem } from './day-range'
import { ListStatus } from './list-status'
import { type SortColumn, sortOf } from './sort'

interface AuditActionGroup {
  readonly label: string
  readonly actions: readonly { readonly action: string; readonly label: string }[]
}

/** What an audit screen offers to filter by. */
export interface AuditOptions {
  readonly groups: readonly AuditActionGroup[]
  readonly types: readonly { readonly type: string; readonly label: string }[]
  /** The words of every action and resource type, by code. */
  readonly actionLabels: ReadonlyMap<string, string>
  readonly typeLabels: ReadonlyMap<string, string>
}

/** The options of an audit screen, in the order given: actions by group and resource types, each code with its words. */
export function auditOptions(
  groups: Readonly<Record<string, Readonly<Record<string, string>>>>,
  types: Readonly<Record<string, string>>,
): AuditOptions {
  return {
    groups: Object.entries(groups).map(([label, actions]) => ({
      label,
      actions: Object.entries(actions).map(([action, words]) => ({ action, label: words })),
    })),
    types: Object.entries(types).map(([type, label]) => ({ type, label })),
    actionLabels: new Map(Object.values(groups).flatMap((actions) => Object.entries(actions))),
    typeLabels: new Map(Object.entries(types)),
  }
}

/** Who acted; a screen maps the word to its service's enum. */
const ACTOR_KINDS = ['', 'user', 'system', 'unknown'] as const
const NEWEST_FIRST = '-occurred_at'
export const AUDIT_SORT: readonly SortColumn[] = [{ key: 'occurred_at', label: 'Thời điểm' }]
/** The parameters the filters use; clearing them keeps the order. */
const PARAMS = ['q', 'action', 'actor', 'who', 'type', 'resourceId', 'from', 'to', 'branch', 'outcome']

/** An audit list's filters, as the address holds them; a value the screen does not know is dropped. */
export interface AuditFilterState {
  readonly options: AuditOptions
  readonly value: Signal<{
    q: string
    action: string
    actor: string
    who: (typeof ACTOR_KINDS)[number]
    type: string
    resourceId: string
    from: string
    to: string
  }>
  readonly active: Signal<boolean>
  /** Why the period cannot be asked for: nothing is asked of the server until it is corrected. */
  readonly problem: Signal<string>
  readonly sort: Signal<string>
  /** The filters as both audit requests name them. */
  readonly request: Signal<{
    search: string
    searchActions: string[]
    action: string
    actor: string
    resourceType: string
    resourceId: string
    fromDate: string
    toDate: string
    oldestFirst: boolean
  }>
  readonly param: UrlState['param']
  readonly go: UrlState['go']
  readonly clear: () => void
}

export function injectAuditFilters(options: AuditOptions): AuditFilterState {
  const { param, go } = injectUrlState()
  const text = (name: string) => optionalString(param(name), 100)?.trim() ?? ''
  const actions = options.groups.flatMap((group) => group.actions)
  const value = computed(() => ({
    q: text('q'),
    action: actions.find(({ action }) => action === param('action'))?.action ?? '',
    actor: text('actor'),
    who: optionalEnum(ACTOR_KINDS, param('who')) ?? ('' as const),
    type: options.types.find(({ type }) => type === param('type'))?.type ?? '',
    resourceId: text('resourceId'),
    from: param('from'),
    to: param('to'),
  }))
  const sort = computed(() => sortOf(AUDIT_SORT, param('sort'), NEWEST_FIRST))
  return {
    options,
    value,
    sort,
    param,
    go,
    active: computed(() => PARAMS.some((name) => param(name) !== '')),
    problem: computed(() => dayRangeProblem(value().from, value().to)),
    request: computed(() => {
      const { q, action, actor, type, resourceId, from, to } = value()
      return {
        search: q,
        // The server knows codes only: it is told which actions this screen calls by the words typed.
        searchActions: q ? actions.filter(({ label }) => matchesText(label, q)).map((entry) => entry.action) : [],
        action,
        actor,
        resourceType: type,
        resourceId,
        fromDate: from,
        toDate: to,
        oldestFirst: sort() !== NEWEST_FIRST,
      }
    }),
    clear: () => {
      go(Object.fromEntries(PARAMS.map((name) => [name, ''])))
    },
  }
}

/** The filter bar of both audit screens; a screen adds its own fields with `vsFilter`. */
@Component({
  selector: 'vs-audit-filters',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, LucideSearch, NzButtonModule, NzInputModule, NzSelectModule, DayRange, ListStatus],
  template: `
    <form
      role="search"
      aria-label="Lọc nhật ký"
      class="mb-3 space-y-2 rounded-md border border-border bg-surface p-3"
      (submit)="$event.preventDefault(); apply()"
    >
      <div class="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div class="space-y-1 sm:col-span-2">
          <label for="audit-search" class="block text-label-md text-muted">Từ khóa</label>
          <div class="flex gap-2">
            <input
              nz-input
              id="audit-search"
              name="q"
              type="search"
              maxlength="100"
              class="min-w-0 flex-1"
              placeholder="Nhập từ khóa"
              aria-describedby="audit-search-hint"
              [ngModel]="draftQ()"
              (ngModelChange)="draftQ.set($event)"
            />
            <button nz-button type="submit"><svg lucideSearch class="size-4" aria-hidden="true"></svg>Tìm kiếm</button>
          </div>
          <p id="audit-search-hint" class="text-body-sm text-muted">Tìm trong hành động, người thực hiện, tên hoặc mã đối tượng.</p>
        </div>
        <div class="space-y-1">
          <label for="audit-action" class="block text-label-md text-muted">Hành động</label>
          <nz-select
            nzId="audit-action"
            name="action"
            class="w-full"
            nzShowSearch
            nzNotFoundContent="Không có hành động phù hợp"
            [nzFilterOption]="matches"
            [ngModel]="state().value().action"
            (ngModelChange)="apply({ action: $event })"
          >
            <nz-option nzValue="" nzLabel="Tất cả" />
            @for (group of state().options.groups; track group.label) {
              <nz-option-group [nzLabel]="group.label">
                @for (entry of group.actions; track entry.action) {
                  <nz-option [nzValue]="entry.action" [nzLabel]="entry.label" />
                }
              </nz-option-group>
            }
          </nz-select>
        </div>
        <div class="space-y-1">
          <label for="audit-type" class="block text-label-md text-muted">Loại đối tượng</label>
          <select
            #type
            id="audit-type"
            class="vs-native-select w-full"
            [value]="state().value().type"
            (change)="apply({ type: type.value })"
          >
            <option value="">Tất cả</option>
            @for (entry of state().options.types; track entry.type) {
              <option [value]="entry.type" [selected]="entry.type === state().value().type">{{ entry.label }}</option>
            }
          </select>
        </div>
        <ng-content select="[vsFilter]" />
        <div class="space-y-1">
          <label for="audit-actor" class="block text-label-md text-muted">Tên người thực hiện</label>
          <input
            nz-input
            id="audit-actor"
            name="actor"
            type="search"
            maxlength="100"
            [ngModel]="draftActor()"
            (ngModelChange)="draftActor.set($event)"
          />
        </div>
        <div class="space-y-1">
          <label for="audit-who" class="block text-label-md text-muted">Thực hiện bởi</label>
          <select #who id="audit-who" class="vs-native-select w-full" (change)="apply({ who: who.value })">
            <option value="" [selected]="!state().value().who">Tất cả</option>
            <option value="user" [selected]="state().value().who === 'user'">Người dùng</option>
            <option value="system" [selected]="state().value().who === 'system'">Hệ thống</option>
            <option value="unknown" [selected]="state().value().who === 'unknown'">Không rõ người dùng</option>
          </select>
        </div>
        <vs-day-range
          class="sm:col-span-2"
          controlId="audit"
          [from]="state().value().from"
          [to]="state().value().to"
          (fromChange)="apply({ from: $event })"
          (toChange)="apply({ to: $event })"
        />
      </div>
      <vs-list-status
        [count]="count()"
        [filtered]="state().active()"
        [columns]="columns"
        [sort]="state().sort()"
        fallback="-occurred_at"
        (sortChange)="state().go({ sort: $event })"
        (cleared)="clear()"
      />
    </form>
  `,
})
export class AuditFilters {
  readonly state = input.required<AuditFilterState>()
  /** How many records the page shows, in words. */
  readonly count = input.required<string>()
  protected readonly columns = AUDIT_SORT
  protected readonly matches = matchesOption
  protected readonly draftQ = linkedSignal(() => this.state().value().q)
  protected readonly draftActor = linkedSignal(() => this.state().value().actor)

  /** Applies a changed field together with what is typed in the text fields. */
  protected apply(change: Readonly<Record<string, string>> = {}): void {
    this.state().go({ q: this.draftQ().trim(), actor: this.draftActor().trim(), ...change })
  }

  protected clear(): void {
    this.draftQ.set('')
    this.draftActor.set('')
    this.state().clear()
  }
}
