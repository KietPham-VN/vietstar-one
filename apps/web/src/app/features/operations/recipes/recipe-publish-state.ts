import { Injectable, inject, signal } from '@angular/core'
import type { Recipe } from '@vietstar/api-client/operations/recipes'
import { IdempotencyKey } from '../../../core/forms/idempotency'
import { QueryClient } from '../../../core/query/query-client'
import type { DraftLine } from './recipe-draft'

/**
 * The series a target's versions are published in: the company's (`branchId` empty) or a branch's own, with the newest
 * version in it. A branch's recipe in force can be the company's, which says nothing about the branch's own series.
 */
export interface RecipeSeries {
  readonly branchId: string
  readonly newest: number
}

/** A published version the next one waits for: the series before the publish, and the version the answer named, if any. */
export interface PublishWait {
  readonly series: RecipeSeries
  readonly published?: Recipe
}

function newerIn(series: RecipeSeries, recipe: Recipe): boolean {
  return recipe.branchId === series.branchId && recipe.version > series.newest
}

/**
 * Whether `recipe`, the newest version of the target's series read, is past the wait: the version the answer named or
 * a newer one of its series, else (no version named) one newer than the series before the publish. `branchId` tells a
 * branch's own version from the company's; a version published meanwhile by someone else, older than the one named,
 * does not count.
 */
export function confirmsWait(wait: PublishWait, recipe: Recipe | null): boolean {
  if (!recipe) return false
  const published = wait.published
  if (!published) return newerIn(wait.series, recipe)
  return recipe.id === published.id || newerIn({ branchId: published.branchId, newest: published.version }, recipe)
}

/**
 * One target's publishing, kept apart from the form: a failed read removes the form, and the form that comes back
 * finds the draft being written, the publish still being sent and the version it waits for.
 */
export class PublishTarget {
  readonly draft = signal<DraftLine[]>([])
  /** The version the draft started from (none for a first one): what publishing the draft would change. */
  readonly baseline = signal<Recipe | null>(null)
  /** A publish is being sent: nothing else is sent for the target until it settles. */
  readonly sending = signal(false)
  /** After publishing, the version the next one waits for, so it is not published under the label of the history before. */
  readonly wait = signal<PublishWait | undefined>(undefined)
  /** The attempt's key, kept for a retry when the outcome of the last one is unknown. */
  readonly idempotency = new IdempotencyKey()
  /** The version the draft last started from: a reload of the same version keeps the draft. */
  startedFrom: string | undefined
  /** The next key of a draft line. */
  nextKey = 0
}

/** The targets' publishing by session: the session's end starts every target again. */
@Injectable({ providedIn: 'root' })
export class RecipePublishState {
  private readonly queryClient = inject(QueryClient)
  private readonly targets = new Map<string, PublishTarget>()
  private generation = -1

  of(target: string): PublishTarget {
    const generation = this.queryClient.generation()
    if (generation !== this.generation) {
      this.targets.clear()
      this.generation = generation
    }
    let state = this.targets.get(target)
    if (!state) {
      state = new PublishTarget()
      this.targets.set(target, state)
    }
    return state
  }
}
