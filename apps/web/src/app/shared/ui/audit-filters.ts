import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, type Signal, type WritableSignal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { LucideSearch } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { matchesText } from '../../core/format/search-text'
import { optionalEnum, optionalString } from '../../core/routing/search-params'
import { injectUrlState, type UrlState } from '../../core/routing/url-state'
import { DayRange, dayRangeProblem } from './day-range'
import { ListStatus } from './list-status'
import { MoreFilters } from './more-filters'
import { SearchSelect, type SearchSelectGroup } from './search-select'
import { type SortColumn, sortOf } from './sort'

interface AuditActionGroup {
  readonly label: string
  readonly actions: readonly { readonly action: string; readonly label: string }[]
}

/** What an audit screen offers to filter by. */
export interface AuditOptions {
  readonly groups: readonly AuditActionGroup[]
  readonly types: readonly { readonly type: string; readonly label: string }[]
}

/**
 * The options of an audit screen, in the order given: the words of its actions and resource types by code, and the
 * business areas its actions are listed under. An area names the second part of its actions' codes
 * (`operations.stock.received` is of `stock`).
 */
export function auditOptions(
  actions: ReadonlyMap<string, string>,
  types: ReadonlyMap<string, string>,
  areas: Readonly<Record<string, readonly string[]>>,
): AuditOptions {
  return {
    groups: Object.entries(areas).map(([label, subjects]) => ({
      label,
      actions: [...actions]
        .filter(([action]) => subjects.includes(action.split('.')[1] ?? ''))
        .map(([action, words]) => ({ action, label: words })),
    })),
    types: [...types].map(([type, label]) => ({ type, label })),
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
  /** How many filters are in use besides the keyword; a period is one. */
  readonly used: Signal<number>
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
  /** What is typed in the text fields and not applied yet; another filter or order never discards it. */
  readonly draftQ: WritableSignal<string>
  readonly draftActor: WritableSignal<string>
  readonly param: UrlState['param']
  readonly go: UrlState['go']
  /** Applies a changed field together with what is typed in the text fields. */
  readonly apply: (change?: Readonly<Record<string, string>>) => void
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
    // As the address has it: the server refuses one that is not an identifier, which would otherwise list everything.
    resourceId: param('resourceId').trim(),
    from: param('from'),
    to: param('to'),
  }))
  const draft = (name: 'q' | 'actor') => {
    const applied = computed(() => value()[name])
    return linkedSignal(() => applied())
  }
  const draftQ = draft('q')
  const draftActor = draft('actor')
  const sort = computed(() => sortOf(AUDIT_SORT, param('sort'), NEWEST_FIRST))
  return {
    options,
    value,
    sort,
    draftQ,
    draftActor,
    param,
    go,
    apply: (change = {}) => {
      go({ q: draftQ().trim(), actor: draftActor().trim(), ...change })
    },
    active: computed(() => PARAMS.some((name) => param(name) !== '')),
    used: computed(() => PARAMS.filter((name) => name !== 'q' && param(name) !== '' && !(name === 'to' && param('from'))).length),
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
      draftQ.set('')
      draftActor.set('')
      go(Object.fromEntries(PARAMS.map((name) => [name, ''])))
    },
  }
}

/** The filter bar of both audit screens; a screen adds its own fields with `vsFilter`. */
@Component({
  selector: 'vs-audit-filters',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, LucideSearch, NzButtonModule, NzInputModule, DayRange, ListStatus, MoreFilters, SearchSelect],
  template: `
    <form
      role="search"
      aria-label="Lọc nhật ký"
      class="mb-3 space-y-2 rounded-md border border-border bg-surface p-3"
      (submit)="$event.preventDefault(); state().apply()"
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
              [ngModel]="state().draftQ()"
              (ngModelChange)="state().draftQ.set($event)"
            />
            <button nz-button type="submit"><svg lucideSearch class="size-4" aria-hidden="true"></svg>Tìm kiếm</button>
          </div>
          <p id="audit-search-hint" class="text-body-sm text-muted">Tìm trong hành động, người thực hiện, tên hoặc mã đối tượng.</p>
        </div>
        <vs-more-filters [count]="state().used()" [attention]="!!state().problem()">
          <div class="space-y-1">
            <label for="audit-action" class="block text-label-md text-muted">Hành động</label>
            <vs-search-select
              controlId="audit-action"
              label="Hành động"
              noMatch="Không có hành động phù hợp"
              [groups]="actionGroups()"
              [value]="state().value().action"
              (valueChange)="state().apply({ action: $event })"
            />
          </div>
          <div class="space-y-1">
            <label for="audit-type" class="block text-label-md text-muted">Loại đối tượng</label>
            <select
              #type
              id="audit-type"
              class="vs-native-select w-full"
              [value]="state().value().type"
              (change)="state().apply({ type: type.value })"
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
              [ngModel]="state().draftActor()"
              (ngModelChange)="state().draftActor.set($event)"
            />
          </div>
          <div class="space-y-1">
            <label for="audit-who" class="block text-label-md text-muted">Thực hiện bởi</label>
            <select #who id="audit-who" class="vs-native-select w-full" (change)="state().apply({ who: who.value })">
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
            (fromChange)="state().apply({ from: $event })"
            (toChange)="state().apply({ to: $event })"
          />
          <p class="self-end text-body-sm text-muted sm:col-span-2">Ngày lọc và thời điểm hiển thị theo giờ Việt Nam (UTC+07:00).</p>
        </vs-more-filters>
      </div>
      <vs-list-status
        [count]="count()"
        [filtered]="state().active()"
        [columns]="columns"
        [sort]="state().sort()"
        fallback="-occurred_at"
        (sortChange)="state().go({ sort: $event })"
        (cleared)="state().clear()"
      />
    </form>
  `,
})
export class AuditFilters {
  readonly state = input.required<AuditFilterState>()
  /** How many records the page shows, in words. */
  readonly count = input.required<string>()
  protected readonly columns = AUDIT_SORT
  protected readonly actionGroups = computed((): readonly SearchSelectGroup[] => [
    { label: '', options: [{ value: '', label: 'Tất cả' }] },
    ...this.state().options.groups.map(({ label, actions }) => ({
      label,
      options: actions.map((entry) => ({ value: entry.action, label: entry.label })),
    })),
  ])
}
