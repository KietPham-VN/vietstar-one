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
import { API_TRANSPORT } from '../../../core/api/api-transport'
import { connectCode } from '../../../core/errors'
import { injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import type { QueryLike } from '../../../shared/ui/query-state'

/** The company's branches (ListBranches), active ones first, then by code. */
export function injectBranches(injector: Injector = inject(Injector)) {
  const query = injectQuery(() => ({ method: BranchService.method.listBranches, input: {} }), injector)
  const branches = computed(() =>
    (query.data()?.branches ?? []).toSorted((a, b) => Number(b.active) - Number(a.active) || a.code.localeCompare(b.code)),
  )
  return { query, branches }
}

/** The branch a page works on: the one named by the `branch` query parameter (its code), else the first active one. */
export function chosenBranch(branches: Signal<readonly Branch[]>, code: Signal<string | undefined>): Signal<Branch | undefined> {
  return computed(() => {
    const list = branches()
    return list.find((branch) => branch.code === code()) ?? list.find((branch) => branch.active)
  })
}

/**
 * The branch a page shows, as a native select (the staff application's simple choice control). Emits the chosen
 * branch's code, which the page keeps in its address.
 */
@Component({
  selector: 'vs-branch-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  host: { class: 'flex items-center gap-2' },
  template: `
    <label [for]="id()" class="text-label-md text-muted">Chi nhánh</label>
    <select [id]="id()" class="vs-native-select w-56" [ngModel]="value()" (ngModelChange)="changed.emit($event)">
      @for (branch of branches(); track branch.id) {
        <option [value]="branch.code">{{ branch.code }} · {{ branch.name }}</option>
      }
    </select>
  `,
})
export class BranchPicker {
  readonly id = input('branch-picker')
  readonly branches = input.required<readonly Branch[]>()
  readonly value = input<string>()
  readonly changed = output<string>()
}

/** The current recipe of each size (GetRecipe), `null` for a size without one. */
export type RecipeMap = ReadonlyMap<string, Recipe | null>

/**
 * The current recipe of every size in `variantIds`, loaded together. A size without a recipe answers NotFound, which
 * is `null` here; any other failure is the resource's error. Publishing a recipe (invalidating RecipeService) loads
 * them again.
 */
export function injectRecipes(variantIds: Signal<readonly string[]>, injector: Injector = inject(Injector)) {
  const client = createClient(RecipeService, injector.get(API_TRANSPORT))
  const queries = injector.get(QueryClient)
  return resource({
    params: () => ({ ids: variantIds(), revision: queries.revision(RecipeService), generation: queries.generation() }),
    loader: async ({ params, abortSignal }) => {
      const entries = await Promise.all(
        params.ids.map(async (id): Promise<[string, Recipe | null]> => {
          try {
            const response = await queries.load((signal) => client.getRecipe({ variantId: id }, { signal }), abortSignal)
            return [id, response.recipe ?? null]
          } catch (error) {
            if (connectCode(error) === Code.NotFound) return [id, null]
            throw error
          }
        }),
      )
      return new Map(entries)
    },
    injector,
  })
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
