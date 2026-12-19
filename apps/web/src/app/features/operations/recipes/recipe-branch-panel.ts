import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core'
import { Router } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { type RecipeSubject, RecipeService } from '@vietstar/api-client/operations/recipes'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { connectCode } from '../../../core/errors'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { P } from '../../../core/identity/permissions'
import { workingBranch } from '../../../core/operations/working-branch'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { CurrentUser } from '../../../core/session/current-user'
import { ConfirmDialog } from '../../../shared/ui/confirm-dialog'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { BranchChoicePanel, injectBranches } from '../shared/operations-data'
import { INVALID_LINES, RecipePublishForm, type SendRecipe } from './recipe-publish-form'
import { RecipeLines, RecipeVersions } from './recipe-version'

/** A withdrawal as confirmed: the branch, the subject and the own version shown when the dialog opened. */
interface Withdrawal {
  branchId: string
  code: string
  subject: RecipeSubject['subject']
  ownId: string
  expectedVersion: number
}

const NO_COMPANY_RECIPE = 'Cỡ món chưa có công thức của công ty. Ban hành công thức của công ty trước khi chi nhánh có công thức riêng.'

/**
 * The recipe of a size or a modifier at the working branch (GetBranchRecipe): the one that applies there, the branch's
 * own versions, publishing the next one (PublishBranchRecipe) and withdrawing it (WithdrawBranchRecipe), after which
 * the company recipe, if there is one, applies again. Managing needs `operations.recipes.manage` at that branch.
 */
@Component({
  selector: 'vs-recipe-branch-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, ConfirmDialog, Panel, QueryState, BranchChoicePanel, RecipeLines, RecipePublishForm, RecipeVersions],
  template: `
    <vs-panel title="Công thức tại chi nhánh" [description]="description()">
      <div class="space-y-4 p-4">
        <vs-query-state [query]="branches.query" [compact]="true">
          <ng-template>
            <vs-branch-choice
              controlId="recipe-branch"
              purpose="xem công thức tại chi nhánh"
              [choice]="choice()"
              (changed)="choose($event)"
            />
          </ng-template>
        </vs-query-state>
        @if (choice().branch; as current) {
          <vs-query-state [query]="branchRecipe" [compact]="true">
            <ng-template>
              <p class="text-body-md text-foreground">{{ applies() }}</p>
              @if (effective(); as recipe) {
                <div class="rounded-md border border-border">
                  <vs-recipe-lines [recipe]="recipe" [caption]="'Công thức đang áp dụng tại ' + current.code" />
                </div>
              }
              @if (versions().length > 0) {
                <h3 class="text-headline-sm text-foreground">Phiên bản riêng của chi nhánh</h3>
                <div class="rounded-md border border-border">
                  <vs-recipe-versions
                    [versions]="versions()"
                    [effectiveId]="effective()?.id"
                    [label]="'Phiên bản riêng của ' + current.code"
                  />
                </div>
              }
              @if (canWithdraw() && own()) {
                <button nz-button nzDanger type="button" (click)="openWithdrawal(current)">Rút công thức riêng</button>
              }
              @if (canPublish()) {
                <h3 class="text-headline-sm text-foreground">Ban hành công thức riêng của chi nhánh</h3>
                @if (mayDiffer()) {
                  <div class="rounded-md border border-border">
                    <vs-recipe-publish-form
                      fieldId="branch-line"
                      [target]="'branch:' + current.id + ':' + subject().case + ':' + subject().value"
                      [start]="effective() ?? null"
                      [series]="{ branchId: current.id, newest: nextVersion() - 1 }"
                      [latest]="versions()[0] ?? null"
                      [send]="send"
                      [overrides]="overrides"
                      [submitLabel]="'Ban hành phiên bản riêng ' + nextVersion()"
                    />
                  </div>
                } @else {
                  <p class="text-body-md text-muted">{{ noCompanyRecipe }}</p>
                }
              }
            </ng-template>
          </vs-query-state>
        }
        @if (confirming(); as confirmed) {
          <vs-confirm-dialog
            [open]="true"
            title="Rút công thức riêng của chi nhánh?"
            [description]="
              'Từ lần pha tiếp theo, chi nhánh ' +
              confirmed.code +
              afterWithdrawal() +
              ' Phiên bản riêng ' +
              confirmed.expectedVersion +
              ' vẫn được giữ trong lịch sử.'
            "
            confirmLabel="Rút công thức riêng"
            [destructive]="true"
            [pending]="withdrawing.isPending() || rereading()"
            [error]="withdrawing.error()"
            [overrides]="withdrawOverrides"
            (confirm)="withdraw()"
            (closed)="closeConfirm()"
          >
            @if (rereadFailed()) {
              <div role="alert" class="mt-3 flex flex-wrap items-center gap-2 text-body-md text-error">
                <span>Không tải lại được công thức tại chi nhánh. Tải lại trước khi rút công thức riêng.</span>
                <button nz-button nzSize="small" type="button" (click)="branchRecipe.refetch()">Tải lại</button>
              </div>
            }
          </vs-confirm-dialog>
        }
      </div>
    </vs-panel>
  `,
})
export class RecipeBranchPanel {
  private readonly router = inject(Router)
  private readonly currentUser = inject(CurrentUser)
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  private readonly idempotency = new IdempotencyKey()

  readonly subject = input.required<RecipeSubject['subject']>()
  /** The branch code named in the address, if any. */
  readonly branch = input<string>()
  /** Whether the subject has a company recipe now: withdrawing the branch's own goes back to it, or to none. */
  readonly companyRecipe = input.required<boolean>()
  /** Whether the branch may publish its own recipe: a size needs a company recipe first, a modifier does not. */
  readonly mayDiffer = input.required<boolean>()

  protected readonly noCompanyRecipe = NO_COMPANY_RECIPE
  protected readonly overrides = {
    [Code.InvalidArgument]: INVALID_LINES,
    [Code.FailedPrecondition]: NO_COMPANY_RECIPE,
  }
  protected readonly branches = injectBranches()
  protected readonly choice = workingBranch(this.branches.branches, P.recipesRead, this.branch, { activeOnly: true })
  protected readonly branchRecipe = injectQuery(() => {
    const branch = this.choice().branch
    return branch
      ? { method: RecipeService.method.getBranchRecipe, input: { branchId: branch.id, subject: { subject: this.subject() } } }
      : null
  })
  private readonly publishing = injectMutation(RecipeService.method.publishBranchRecipe)
  protected readonly withdrawing = injectMutation(RecipeService.method.withdrawBranchRecipe)

  protected readonly versions = computed(() => this.branchRecipe.data()?.versions ?? [])
  protected readonly effective = computed(() => this.branchRecipe.data()?.effective)
  /** The branch's own version in force: its newest, unless withdrawn. */
  protected readonly own = computed(() => {
    const newest = this.versions()[0]
    return newest && !newest.withdrawnAt ? newest : undefined
  })
  protected readonly nextVersion = computed(() => (this.versions()[0]?.version ?? 0) + 1)
  /** Withdrawing needs `operations.recipes.manage` at the branch only (WithdrawBranchRecipe). */
  protected readonly canWithdraw = computed(() => {
    const branch = this.choice().branch
    return !!branch && this.currentUser.canAt(P.recipesManage, branch.id)
  })
  /** Publishing also lists the ingredients to choose from. */
  protected readonly canPublish = computed(() => this.canWithdraw() && this.currentUser.can(P.ingredientsRead))
  protected readonly description = computed(
    () =>
      'Chi nhánh có thể có công thức riêng khác công thức của công ty. ' +
      (this.companyRecipe()
        ? 'Khi rút công thức riêng, chi nhánh dùng lại công thức của công ty.'
        : 'Công ty chưa có công thức: khi rút công thức riêng, chi nhánh không còn công thức nào áp dụng.'),
  )
  /** What applies at the branch once its own recipe is withdrawn, after "chi nhánh <code>". */
  protected readonly afterWithdrawal = computed(() =>
    this.companyRecipe() ? ' dùng công thức của công ty.' : ' không còn công thức nào áp dụng.',
  )
  protected readonly applies = computed(() => {
    const recipe = this.effective()
    if (!recipe) return 'Chưa có công thức áp dụng tại chi nhánh này.'
    return recipe.branchId
      ? `Đang áp dụng công thức riêng của chi nhánh, phiên bản ${recipe.version}.`
      : `Đang áp dụng công thức của công ty, phiên bản ${recipe.version}.`
  })
  /** The withdrawal being confirmed, as it was when the dialog opened: the branch, the subject and the own version. */
  protected readonly confirming = signal<Withdrawal | undefined>(undefined)
  /** The read of the branch recipe a refused withdrawal (changed meanwhile) waits for before it can be confirmed again. */
  private readonly staleRead = signal<unknown>(undefined)
  /** Waiting for that read: until it succeeds (a failed one clears the data, and leaves the refusal shown) nothing is sent. */
  private readonly awaitingReread = computed(() => {
    if (this.staleRead() === undefined) return false
    const data = this.branchRecipe.data()
    return data === undefined || data === this.staleRead()
  })
  protected readonly rereadFailed = computed(() => this.awaitingReread() && this.branchRecipe.isError())
  protected readonly rereading = computed(() => this.awaitingReread() && !this.branchRecipe.isError())
  protected readonly withdrawOverrides = {
    [Code.Aborted]: 'Công thức riêng vừa được thay đổi ở nơi khác. Đang tải lại công thức tại chi nhánh.',
    [Code.FailedPrecondition]: 'Công thức riêng đã được rút ở nơi khác. Đang tải lại công thức tại chi nhánh.',
  }

  constructor() {
    // The confirmation is for the version shown when it opened: another own version, or another branch, needs a new one.
    effect(() => {
      const own = this.own()
      const branch = this.choice().branch
      untracked(() => {
        const confirmed = this.confirming()
        // Not before a read has answered: a failed one has no data, which is no reason to drop the refusal shown.
        if (!confirmed || this.withdrawing.isPending() || this.branchRecipe.data() === undefined) return
        if (own?.id !== confirmed.ownId || branch?.id !== confirmed.branchId) this.closeConfirm()
      })
    })
  }

  protected readonly send: SendRecipe = async (lines, idempotencyKey) => {
    const branchId = this.choice().branch?.id ?? ''
    return (await this.publishing.mutate({ branchId, subject: { subject: this.subject() }, lines, idempotencyKey })).recipe
  }

  protected choose(code: string): void {
    void this.router.navigate([], { queryParams: { branch: code }, queryParamsHandling: 'merge', replaceUrl: true })
  }

  protected openWithdrawal(branch: { id: string; code: string }): void {
    const own = this.own()
    if (!own) return
    this.withdrawing.reset()
    this.staleRead.set(undefined)
    this.confirming.set({ branchId: branch.id, code: branch.code, subject: this.subject(), ownId: own.id, expectedVersion: own.version })
  }

  protected async withdraw(): Promise<void> {
    const confirmed = this.confirming()
    if (!confirmed || this.withdrawing.isPending() || this.awaitingReread()) return
    const input = { branchId: confirmed.branchId, subject: { subject: confirmed.subject }, expectedVersion: confirmed.expectedVersion }
    try {
      await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.withdrawing.mutate({ ...input, idempotencyKey }))
      this.confirming.set(undefined)
      this.queryClient.invalidate(RecipeService)
      // What applies now is for the reloaded panel to say.
      this.notify.success('Đã rút công thức riêng của chi nhánh.')
    } catch (failure) {
      // Changed or already withdrawn elsewhere: read the branch recipe again before another attempt (a read without the
      // version closes this). Other failures may be retried as they are.
      const code = connectCode(failure)
      if (code === Code.Aborted || code === Code.FailedPrecondition) {
        this.staleRead.set(this.branchRecipe.data())
        this.branchRecipe.refetch()
      }
    }
  }

  protected closeConfirm(): void {
    this.confirming.set(undefined)
    this.staleRead.set(undefined)
    this.withdrawing.reset()
  }
}
