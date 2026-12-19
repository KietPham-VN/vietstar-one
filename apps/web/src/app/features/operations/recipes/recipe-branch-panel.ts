import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { Router } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { type RecipeSubject, RecipeService } from '@vietstar/api-client/operations/recipes'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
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

const NO_COMPANY_RECIPE = 'Cỡ món chưa có công thức của công ty. Ban hành công thức của công ty trước khi chi nhánh có công thức riêng.'

/**
 * The recipe of a size or a modifier at the working branch (GetBranchRecipe): the one that applies there, the branch's
 * own versions, publishing the next one (PublishBranchRecipe) and withdrawing it (WithdrawBranchRecipe), after which
 * the company recipe applies again. Managing needs `operations.recipes.manage` at that branch.
 */
@Component({
  selector: 'vs-recipe-branch-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, ConfirmDialog, Panel, QueryState, BranchChoicePanel, RecipeLines, RecipePublishForm, RecipeVersions],
  template: `
    <vs-panel
      title="Công thức tại chi nhánh"
      description="Chi nhánh có thể có công thức riêng khác công thức của công ty. Khi rút công thức riêng, chi nhánh dùng lại công thức của công ty."
    >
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
              @if (canManage()) {
                @if (own()) {
                  <button nz-button nzDanger type="button" (click)="confirming.set(true)">Rút công thức riêng</button>
                }
                <h3 class="text-headline-sm text-foreground">Ban hành công thức riêng của chi nhánh</h3>
                @if (companyRecipe()) {
                  <div class="rounded-md border border-border">
                    <vs-recipe-publish-form
                      fieldId="branch-line"
                      [target]="'branch:' + current.id + ':' + subject().case + ':' + subject().value"
                      [start]="effective() ?? null"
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
          <vs-confirm-dialog
            [open]="confirming()"
            title="Rút công thức riêng của chi nhánh?"
            [description]="
              'Từ lần pha tiếp theo, chi nhánh ' + current.code + ' dùng công thức của công ty. Phiên bản riêng vẫn được giữ trong lịch sử.'
            "
            confirmLabel="Rút công thức riêng"
            [destructive]="true"
            [pending]="withdrawing.isPending()"
            [error]="withdrawing.error()"
            (confirm)="withdraw(current.id)"
            (closed)="closeConfirm()"
          />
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
  /** Whether the subject has a company recipe; a size needs one before a branch may differ from it. */
  readonly companyRecipe = input.required<boolean>()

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
  protected readonly canManage = computed(() => {
    const branch = this.choice().branch
    return !!branch && this.currentUser.canAt(P.recipesManage, branch.id) && this.currentUser.can(P.ingredientsRead)
  })
  protected readonly applies = computed(() => {
    const recipe = this.effective()
    if (!recipe) return 'Chưa có công thức áp dụng tại chi nhánh này.'
    return recipe.branchId
      ? `Đang áp dụng công thức riêng của chi nhánh, phiên bản ${recipe.version}.`
      : `Đang áp dụng công thức của công ty, phiên bản ${recipe.version}.`
  })
  protected readonly confirming = signal(false)

  protected readonly send: SendRecipe = async (lines, idempotencyKey) => {
    const branchId = this.choice().branch?.id ?? ''
    return (await this.publishing.mutate({ branchId, subject: { subject: this.subject() }, lines, idempotencyKey })).recipe
  }

  protected choose(code: string): void {
    void this.router.navigate([], { queryParams: { branch: code }, queryParamsHandling: 'merge', replaceUrl: true })
  }

  protected async withdraw(branchId: string): Promise<void> {
    const own = this.own()
    if (!own || this.withdrawing.isPending()) return
    const input = { branchId, subject: { subject: this.subject() }, expectedVersion: own.version }
    try {
      await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.withdrawing.mutate({ ...input, idempotencyKey }))
      this.queryClient.invalidate(RecipeService)
      this.notify.success('Đã rút công thức riêng. Chi nhánh dùng công thức của công ty.')
      this.confirming.set(false)
    } catch {
      // The dialog shows the server's answer.
    }
  }

  protected closeConfirm(): void {
    this.confirming.set(false)
    this.withdrawing.reset()
  }
}
