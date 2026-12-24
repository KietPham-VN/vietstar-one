import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
  input,
  output,
  resource,
  type ResourceRef,
  type Signal,
} from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Code, createClient } from '@connectrpc/connect'
import type { Branch } from '@vietstar/api-client/operations/branches'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { type Recipe, RecipeService } from '@vietstar/api-client/operations/recipes'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { API_TRANSPORT } from '../../../core/api/api-transport'
import { connectCode } from '../../../core/errors'
import { injectQuery } from '../../../core/query/query'
import type { BranchChoice } from '../../../core/operations/working-branch'
import { QueryClient } from '../../../core/query/query-client'
import type { QueryLike } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'

/** The company's branches (ListBranches), active ones first, then by code. */
export function injectBranches(injector: Injector = inject(Injector)) {
  const query = injectQuery(() => ({ method: BranchService.method.listBranches, input: {} }), injector)
  const branches = computed(() =>
    (query.data()?.branches ?? []).toSorted((a, b) => Number(b.active) - Number(a.active) || a.code.localeCompare(b.code)),
  )
  return { query, branches }
}

/**
 * The branch a page shows, as a native select (the staff application's simple choice control). Emits the chosen
 * branch's code, which the page keeps in its address. Without a value it asks for a choice.
 */
@Component({
  selector: 'vs-branch-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  host: { class: 'flex items-center gap-2' },
  template: `
    <label [for]="id()" class="text-label-md text-muted">Chi nhánh</label>
    <select
      [id]="id()"
      class="vs-native-select w-56"
      [disabled]="!ready()"
      [ngModel]="value() ?? ''"
      (ngModelChange)="changed.emit($event)"
    >
      @if (!ready()) {
        <option value="" disabled></option>
      } @else if (!value()) {
        <option value="" disabled>Chọn chi nhánh</option>
      }
      @for (branch of branches(); track branch.id) {
        <option [value]="branch.code">{{ branch.code }} · {{ branch.name }}{{ branch.active ? '' : ' (ngừng hoạt động)' }}</option>
      }
    </select>
  `,
})
export class BranchPicker {
  readonly id = input('branch-picker')
  readonly branches = input.required<readonly Branch[]>()
  /** False until the branches are there: the select keeps its place, disabled and empty. */
  readonly ready = input(true)
  readonly value = input<string>()
  readonly changed = output<string>()
}

/**
 * The working-branch control of a branch page (`workingBranch`): the picker over the branches the user may work at
 * for the page's purpose, a notice when the address names a branch they cannot use, and the states without a
 * branch. The page renders its content only once `choice().branch` is set.
 */
@Component({
  selector: 'vs-branch-choice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzAlertModule, BranchPicker, EmptyState],
  host: { class: 'block space-y-4' },
  template: `
    @if (ready() && choice().unavailable; as code) {
      <nz-alert
        nzType="warning"
        nzShowIcon
        [nzMessage]="'Không thể làm việc tại chi nhánh ' + code"
        nzDescription="Chi nhánh không tồn tại, đã ngừng hoạt động hoặc bạn không có quyền này tại đó. Chọn một chi nhánh khác."
        role="alert"
      />
    }
    @if (ready() && choice().options.length === 0) {
      <vs-empty-state title="Không có chi nhánh để làm việc" [description]="noBranch()" />
    } @else {
      <vs-branch-picker
        [id]="controlId()"
        [branches]="choice().options"
        [ready]="ready()"
        [value]="choice().branch?.code"
        (changed)="changed.emit($event)"
      />
      @if (ready() && !choice().branch && !choice().unavailable) {
        <vs-empty-state title="Chọn chi nhánh làm việc" [description]="'Chọn chi nhánh để ' + purpose() + '.'" />
      }
    }
  `,
})
export class BranchChoicePanel {
  /** The select's id. Not `id`: a static `id` on the host would duplicate it and take the label away from the select. */
  readonly controlId = input('branch-picker')
  readonly choice = input.required<BranchChoice>()
  /** False until the branches are there, on a page that shows this control from the start. */
  readonly ready = input(true)
  /** What the page does at the branch, after "Chọn chi nhánh để": "xem tồn kho". */
  readonly purpose = input.required<string>()
  readonly noBranch = input('Bạn chưa được giao quyền này tại chi nhánh nào. Liên hệ quản trị viên để được phân quyền.')
  readonly changed = output<string>()
}

/** The current recipe of each size (GetRecipe), `null` for a size without one. */
export type RecipeMap = ReadonlyMap<string, Recipe | null>

type RecipeClient = ReturnType<typeof createClient<typeof RecipeService>>

/** The recipe of every id in `ids`, loaded together by `load`; publishing a recipe (invalidating RecipeService) loads them again. */
function injectRecipeMap(
  ids: Signal<readonly string[]>,
  injector: Injector,
  load: (client: RecipeClient, id: string, signal: AbortSignal) => Promise<Recipe | null>,
) {
  const client = createClient(RecipeService, injector.get(API_TRANSPORT))
  const queries = injector.get(QueryClient)
  return resource({
    params: () => ({ ids: ids(), revision: queries.revision(RecipeService), generation: queries.generation() }),
    loader: async ({ params, abortSignal }): Promise<RecipeMap> => {
      const entries = await Promise.all(
        params.ids.map(async (id): Promise<[string, Recipe | null]> => [
          id,
          await queries.load((signal) => load(client, id, signal), abortSignal),
        ]),
      )
      return new Map(entries)
    },
    injector,
  })
}

/**
 * The current company recipe of every size in `variantIds`. A size without a recipe answers NotFound, which is `null`
 * here; any other failure is the resource's error.
 */
export function injectRecipes(variantIds: Signal<readonly string[]>, injector: Injector = inject(Injector)) {
  return injectRecipeMap(variantIds, injector, async (client, variantId, signal) => {
    try {
      return (await client.getRecipe({ variantId }, { signal })).recipe ?? null
    } catch (error) {
      if (connectCode(error) === Code.NotFound) return null
      throw error
    }
  })
}

/** The current company recipe of every modifier in `modifierIds` (GetRecipeHistory), `null` for one without a recipe. */
export function injectModifierRecipes(modifierIds: Signal<readonly string[]>, injector: Injector = inject(Injector)) {
  return injectRecipeMap(modifierIds, injector, async (client, value, signal) => {
    const history = await client.getRecipeHistory({ subject: { subject: { case: 'modifierId', value } } }, { signal })
    return history.effective ?? null
  })
}

/** Several queries as one loading and error state: pending or failed while any one is. Loading again asks only for those. */
export function combineQueries(...queries: readonly QueryLike[]): QueryLike {
  return {
    isPending: computed(() => queries.some((query) => query.isPending())),
    isError: computed(() => queries.some((query) => query.isError())),
    error: computed(() => queries.find((query) => query.isError())?.error()),
    refetch: () => {
      for (const query of queries) if (query.isPending() || query.isError()) query.refetch()
    },
  }
}

/** A resource as the loading and error states read a query (`vs-query-state`). */
export function resourceQuery<T>(ref: ResourceRef<T | undefined>): QueryLike {
  return {
    isPending: computed(() => ref.isLoading() && !ref.hasValue()),
    isError: computed(() => ref.status() === 'error'),
    error: computed(() => ref.error()),
    refetch: () => {
      ref.reload()
    },
  }
}
