import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { type Recipe, RecipeService } from '@vietstar/api-client/operations/recipes'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { fingerprintOf } from '../../../core/forms/idempotency'
import { injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { type RecipeChange, RecipeChanges, recipeChanges } from './recipe-changes'
import { checkDraft, draftFrom, type LineInput } from './recipe-draft'
import { RecipeLinesEditor } from './recipe-lines-editor'
import { confirmsWait, type PublishTarget, RecipePublishState, type RecipeSeries } from './recipe-publish-state'

/** Sends the lines of a new version with the attempt's idempotency key; answers the published version. */
export type SendRecipe = (lines: LineInput[], idempotencyKey: string) => Promise<Recipe | undefined>

/** The message for lines the server refused. */
export const INVALID_LINES = 'Nguyên liệu không còn dùng, định lượng không hợp lệ hoặc hình thức phục vụ bị trùng. Vui lòng kiểm tra lại.'

const UNCHANGED = 'Chưa có thay đổi so với công thức đang áp dụng.'
const KEEPS_COMPANY = 'Giống công thức công ty. Ban hành để chi nhánh giữ nguyên công thức này khi công ty đổi.'

/** A publish waiting for its confirmation: the lines as they were shown, which are the ones sent. */
interface Confirmation {
  readonly lines: LineInput[]
  readonly changes: readonly RecipeChange[]
}

/**
 * Publishing the next version of a recipe (company, modifier or branch): the lines start from `start`, are checked
 * here, confirmed with what they change and sent by `send`. A draft that changes nothing is not published, except by a
 * branch without a recipe of its own: its copy of the company recipe no longer follows the company's next versions. A
 * version never changes once published; the draft starts again from the new one.
 */
@Component({
  selector: 'vs-recipe-publish-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, ConfirmDialog, ErrorAlert, QueryState, EmptyState, RecipeChanges, RecipeLinesEditor],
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
            @if (error() && !confirming()) {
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
              [lines]="state().draft()"
              (linesChange)="state().draft.set($event)"
              [ingredients]="ingredients()"
              [errors]="shown()"
            />
          </fieldset>
          <div class="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface-subtle px-4 py-3">
            @if (same() && !awaitingRead()) {
              <p [id]="fieldId() + '-same'" class="m-0 text-body-sm text-muted">{{ unchanged() ? unchangedText : keepsText }}</p>
            }
            <ng-content />
            <button
              nz-button
              nzType="primary"
              type="submit"
              [disabled]="awaitingRead() || unchanged()"
              [nzLoading]="saving()"
              [attr.aria-describedby]="same() && !awaitingRead() ? fieldId() + '-same' : null"
            >
              {{ submitLabel() }}
            </button>
          </div>
        </form>
        @if (confirming(); as confirmed) {
          <vs-confirm-dialog
            [open]="true"
            [title]="submitLabel() + '?'"
            description="Áp dụng từ lần pha tiếp theo. Phiên bản đã ban hành không sửa hay xóa được."
            [confirmLabel]="submitLabel()"
            [pending]="saving()"
            [error]="error()"
            [overrides]="overrides()"
            (confirm)="publish(confirmed.lines)"
            (closed)="confirming.set(undefined)"
          >
            @if (confirmed.changes.length > 0) {
              <vs-recipe-changes
                [changes]="confirmed.changes"
                [label]="state().baseline() ? 'So với công thức đang áp dụng' : 'Công thức gồm'"
              />
            } @else {
              <p class="m-0 text-body-md text-foreground">{{ keepsText }}</p>
            }
          </vs-confirm-dialog>
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class RecipePublishForm {
  private readonly queryClient = inject(QueryClient)
  private readonly publishState = inject(RecipePublishState)
  private readonly notify = inject(NzMessageService)

  /** What the version is for (`variant:…`, `branch:…:modifier:…`): part of the attempt's fingerprint. */
  readonly target = input.required<string>()
  /** The start of the line fields' ids, unique on the page. */
  readonly fieldId = input('line')
  /** The version the draft starts from; `null` starts empty, `undefined` waits for it to load. */
  readonly start = input<Recipe | null>()
  /** The series published in; the company's, with `start` its newest version, unless given. */
  readonly series = input<RecipeSeries>()
  /**
   * The newest version of the series, withdrawn or not, which confirms a publish: `start` unless given (at a branch,
   * the recipe in force can be the company's, or none once the version published was withdrawn).
   */
  readonly latest = input<Recipe | null>()
  readonly submitLabel = input.required<string>()
  readonly send = input.required<SendRecipe>()
  readonly overrides = input<Partial<Record<Code, string>>>({ [Code.InvalidArgument]: INVALID_LINES })

  protected readonly ingredientList = injectQuery(() => ({ method: InventoryService.method.listIngredients, input: {} }))
  protected readonly ingredients = computed(() =>
    (this.ingredientList.data()?.ingredients ?? []).filter((i) => i.active).toSorted((a, b) => a.name.localeCompare(b.name, 'vi')),
  )
  private readonly byId = computed(() => new Map(this.ingredients().map((ingredient) => [ingredient.id, ingredient])))

  /** The target's draft, publish and wait, which outlast this form. */
  protected readonly state = computed(() => this.publishState.of(this.target()))
  protected readonly saving = computed(() => this.state().sending())
  private readonly waiting = computed(() => this.state().wait())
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
  private readonly checked = computed(() => checkDraft(this.state().draft(), this.byId()))
  protected readonly shown = computed(() => (this.submitted() ? this.checked().errors : {}))
  private readonly changes = computed(() => recipeChanges(this.state().baseline(), this.checked().lines, this.byId()))
  /** The draft is the recipe it started from. One with mistakes is not: submitting it names them. */
  protected readonly same = computed(
    () => this.state().baseline() !== null && this.changes().length === 0 && Object.keys(this.checked().errors).length === 0,
  )
  /** Publishing the draft would do nothing. A branch's first copy of the company recipe does: it stays when the company's changes. */
  protected readonly unchanged = computed(
    () => this.same() && (this.state().baseline()?.branchId ?? '') === (this.series()?.branchId ?? ''),
  )
  protected readonly unchangedText = UNCHANGED
  protected readonly keepsText = KEEPS_COMPANY
  /** The publish being confirmed; another target, or a draft that starts again, needs a new confirmation. */
  protected readonly confirming = linkedSignal<PublishTarget, Confirmation | undefined>({
    source: this.state,
    computation: () => undefined,
  })

  constructor() {
    // Start the draft from the version given once it is known, when the target or the version changes, and after this
    // form publishes; not when the same version reloads (another command invalidating the recipes).
    effect(() => {
      const start = this.start()
      const latest = this.latest()
      const state = this.state()
      if (start === undefined) return
      untracked(() => {
        const waiting = state.wait()
        if (waiting && !confirmsWait(waiting, latest === undefined ? start : latest)) {
          // A read from before the publish keeps the lock and the draft, which starts from the version published if
          // known, or from what is read only when there is none yet.
          this.staleRead.set(true)
          if (waiting.published) this.startFrom(state, waiting.published)
          else if (state.startedFrom === undefined) this.startFrom(state, start)
          return
        }
        state.wait.set(undefined)
        this.staleRead.set(false)
        this.startFrom(state, start)
      })
    })
  }

  /** Starts the draft from `recipe`, unless it already started from that version. */
  private startFrom(state: PublishTarget, recipe: Recipe | null): void {
    const from = [recipe?.id ?? 'none', recipe?.version ?? 0].join('|')
    if (from === state.startedFrom) return
    state.startedFrom = from
    state.draft.set(draftFrom(recipe, () => state.nextKey++))
    state.baseline.set(recipe)
    this.submitted.set(false)
    this.confirming.set(undefined)
  }

  protected reread(): void {
    this.queryClient.invalidate(RecipeService)
  }

  /** Checks the draft and asks to confirm what it changes. */
  protected submit(): void {
    this.submitted.set(true)
    const { errors, lines } = this.checked()
    const state = this.state()
    if (Object.keys(errors).length > 0 || this.unchanged() || state.sending() || state.wait()) return
    this.error.set(undefined)
    this.confirming.set({ lines, changes: this.changes() })
  }

  protected async publish(lines: LineInput[]): Promise<void> {
    const state = this.state()
    if (state.sending() || state.wait()) return
    // Recorded before sending, so a form that comes back meanwhile does not send another version.
    state.sending.set(true)
    this.error.set(undefined)
    const target = this.target()
    const series = this.series() ?? { branchId: '', newest: this.start()?.version ?? 0 }
    const generation = this.queryClient.generation()
    try {
      const recipe = await state.idempotency.run(fingerprintOf({ target, lines }), (key) => this.send()(lines, key))
      // The session ended meanwhile: the next one starts again, without this answer.
      if (this.queryClient.generation() !== generation) return
      this.confirming.set(undefined)
      // The published version is the next draft's baseline at once; its reload then changes nothing.
      if (recipe) this.startFrom(state, recipe)
      this.staleRead.set(false)
      state.wait.set({ series, published: recipe })
      this.queryClient.invalidate(RecipeService, MenuService)
      this.notify.success(`Đã ban hành phiên bản ${recipe?.version ?? ''}.`)
    } catch (failure) {
      if (this.queryClient.generation() === generation) this.error.set(failure)
    } finally {
      state.sending.set(false)
    }
  }
}
