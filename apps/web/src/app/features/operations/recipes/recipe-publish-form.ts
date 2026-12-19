import { ChangeDetectionStrategy, Component, computed, effect, Injectable, inject, input, signal, untracked } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { type Recipe, RecipeService } from '@vietstar/api-client/operations/recipes'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { checkDraft, type DraftLine, draftFrom, type LineInput } from './recipe-draft'
import { RecipeLinesEditor } from './recipe-lines-editor'

/** Sends the lines of a new version with the attempt's idempotency key; answers the published version. */
export type SendRecipe = (lines: LineInput[], idempotencyKey: string) => Promise<Recipe | undefined>

/** The message for lines the server refused. */
export const INVALID_LINES = 'Nguyên liệu không còn dùng, định lượng không hợp lệ hoặc hình thức phục vụ bị trùng. Vui lòng kiểm tra lại.'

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
 * The versions waited for, by target, outside the form: a failed read of the history removes the form, and the read
 * that brings it back may still show the version before. The session's end drops them.
 */
@Injectable({ providedIn: 'root' })
export class RecipePublishWaits {
  private readonly queryClient = inject(QueryClient)
  private readonly waits = signal(new Map<string, PublishWait & { generation: number }>())

  get(target: string): PublishWait | undefined {
    const wait = this.waits().get(target)
    return wait?.generation === this.queryClient.generation() ? wait : undefined
  }

  /**
   * Whether `recipe` is past the wait: the version the answer named or a newer one of its series, else (no version
   * named) one newer than the series before the publish. `branchId` tells a branch's own version from the company's;
   * a version published meanwhile by someone else, older than the one named, does not count.
   */
  static confirms(wait: PublishWait, recipe: Recipe | null): boolean {
    if (!recipe) return false
    const published = wait.published
    if (!published) return newerIn(wait.series, recipe)
    return recipe.id === published.id || newerIn({ branchId: published.branchId, newest: published.version }, recipe)
  }

  set(target: string, wait: PublishWait | undefined): void {
    this.waits.update((waits) => {
      const next = new Map(waits)
      if (wait) next.set(target, { ...wait, generation: this.queryClient.generation() })
      else next.delete(target)
      return next
    })
  }
}

/**
 * Publishing the next version of a recipe (company, modifier or branch): the lines start from `start`, are checked
 * here and sent by `send`. A version never changes once published; the draft starts again from the new one.
 */
@Component({
  selector: 'vs-recipe-publish-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, ErrorAlert, QueryState, EmptyState, RecipeLinesEditor],
  host: { class: 'block' },
  template: `
    <!-- The ingredient list loads (and fails) here, so the versions shown around the form stay readable. -->
    <vs-query-state [query]="ingredientList">
      <ng-template>
        <form novalidate (submit)="$event.preventDefault(); submit()">
          <!-- Outside the fieldset: its retry stays usable while the draft is locked. -->
          @if (awaitingRead()) {
            <div role="status" class="flex flex-wrap items-center gap-2 px-4 pt-4 text-body-sm text-muted">
              <span>{{ waitingText() }}</span>
              @if (staleRead()) {
                <button nz-button nzSize="small" type="button" (click)="reread()">Tải lại</button>
              }
            </div>
          }
          <!-- Locked while publishing, so an edit cannot be lost when the published version reloads the draft. -->
          <fieldset class="space-y-3 p-4" [disabled]="locked()">
            @if (error()) {
              <vs-error-alert [error]="error()" [overrides]="overrides()" />
            }
            @if (shown()['lines']; as linesError) {
              <p role="alert" class="text-body-sm text-error">{{ linesError }}</p>
            }
            @if (ingredients().length === 0) {
              <vs-empty-state title="Chưa có nguyên liệu nào" description="Thêm nguyên liệu tại trang Nguyên liệu trước." />
            }
            <vs-recipe-lines-editor
              [fieldId]="fieldId()"
              [disabled]="locked()"
              [(lines)]="draft"
              [ingredients]="ingredients()"
              [errors]="shown()"
            />
          </fieldset>
          <div class="flex justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
            <ng-content />
            <button nz-button nzType="primary" type="submit" [disabled]="awaitingRead()" [nzLoading]="saving()">{{ submitLabel() }}</button>
          </div>
        </form>
      </ng-template>
    </vs-query-state>
  `,
})
export class RecipePublishForm {
  private readonly queryClient = inject(QueryClient)
  private readonly waits = inject(RecipePublishWaits)
  private readonly notify = inject(NzMessageService)
  private readonly idempotency = new IdempotencyKey()
  private nextKey = 0
  /** The target and version the draft last started from: a reload of the same version keeps the draft. */
  private startedFrom: string | undefined

  /** What the version is for (`variant:…`, `branch:…:modifier:…`): part of the attempt's fingerprint. */
  readonly target = input.required<string>()
  /** The start of the line fields' ids, unique on the page. */
  readonly fieldId = input('line')
  /** The version the draft starts from; `null` starts empty, `undefined` waits for it to load. */
  readonly start = input<Recipe | null>()
  /** The series published in; the company's, with `start` its newest version, unless given. */
  readonly series = input<RecipeSeries>()
  readonly submitLabel = input.required<string>()
  readonly send = input.required<SendRecipe>()
  readonly overrides = input<Partial<Record<Code, string>>>({ [Code.InvalidArgument]: INVALID_LINES })

  protected readonly ingredientList = injectQuery(() => ({ method: InventoryService.method.listIngredients, input: {} }))
  protected readonly ingredients = computed(() =>
    (this.ingredientList.data()?.ingredients ?? []).filter((i) => i.active).toSorted((a, b) => a.name.localeCompare(b.name, 'vi')),
  )
  private readonly byId = computed(() => new Map(this.ingredients().map((ingredient) => [ingredient.id, ingredient])))

  protected readonly draft = signal<DraftLine[]>([])
  protected readonly saving = signal(false)
  /**
   * After publishing, the next version waits for a read showing a version other than the one before, so it is not
   * published under the label of the history before.
   */
  private readonly waiting = computed(() => this.waits.get(this.target()))
  protected readonly awaitingRead = computed(() => this.waiting() !== undefined)
  /** A read came back still showing the version before: it can be read again. */
  protected readonly staleRead = signal(false)
  /** Editing waits too when the answer named no version: the draft's baseline is not known yet. */
  protected readonly locked = computed(() => {
    const waiting = this.waiting()
    return this.saving() || (!!waiting && !waiting.published)
  })
  protected readonly waitingText = computed(() =>
    this.locked() && !this.saving()
      ? 'Đang chờ tải phiên bản vừa ban hành trước khi sửa tiếp.'
      : 'Đang chờ tải phiên bản vừa ban hành trước khi ban hành phiên bản tiếp theo.',
  )
  protected readonly error = signal<unknown>(undefined)
  private readonly submitted = signal(false)
  private readonly checked = computed(() => checkDraft(this.draft(), this.byId()))
  protected readonly shown = computed(() => (this.submitted() ? this.checked().errors : {}))

  constructor() {
    // Start the draft from the version given once it is known, when the target or the version changes, and after this
    // form publishes; not when the same version reloads (another command invalidating the recipes).
    effect(() => {
      const start = this.start()
      const target = this.target()
      if (start === undefined) return
      untracked(() => {
        const waiting = this.waits.get(target)
        if (waiting && !RecipePublishWaits.confirms(waiting, start)) {
          // A read from before the publish keeps the lock and the draft, which starts from the version published if
          // known, or from what is read only when the form has none yet (it came back after a failed read).
          this.staleRead.set(true)
          if (waiting.published) this.startFrom(target, waiting.published)
          else if (this.startedFrom === undefined) this.startFrom(target, start)
          return
        }
        this.waits.set(target, undefined)
        this.staleRead.set(false)
        this.startFrom(target, start)
      })
    })
  }

  /** Starts the draft from `recipe`, unless it already started from that version. */
  private startFrom(target: string, recipe: Recipe | null): void {
    const from = [target, recipe?.id ?? 'none', recipe?.version ?? 0].join('|')
    if (from === this.startedFrom) return
    this.startedFrom = from
    this.draft.set(draftFrom(recipe, () => this.nextKey++))
    this.submitted.set(false)
  }

  protected reread(): void {
    this.queryClient.invalidate(RecipeService)
  }

  protected async submit(): Promise<void> {
    this.submitted.set(true)
    const { errors, lines } = this.checked()
    if (Object.keys(errors).length > 0 || this.saving() || this.awaitingRead()) return
    this.saving.set(true)
    this.error.set(undefined)
    const target = this.target()
    const series = this.series() ?? { branchId: '', newest: this.start()?.version ?? 0 }
    try {
      const recipe = await this.idempotency.run(fingerprintOf({ target: this.target(), lines }), (key) => this.send()(lines, key))
      // The published version is the next draft's baseline at once; its reload then changes nothing.
      if (recipe) this.startFrom(target, recipe)
      this.staleRead.set(false)
      this.waits.set(target, { series, published: recipe })
      this.queryClient.invalidate(RecipeService, MenuService)
      this.notify.success(`Đã ban hành phiên bản ${recipe?.version ?? ''}.`)
    } catch (failure) {
      this.error.set(failure)
    } finally {
      this.saving.set(false)
    }
  }
}
