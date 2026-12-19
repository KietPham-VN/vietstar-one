import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { ActivatedRoute, RouterLink } from '@angular/router'
import type { GetMenuResponse } from '@vietstar/api-client/operations/menu'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { type RecipeSubject, RecipeService } from '@vietstar/api-client/operations/recipes'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { hasGlobalPermission, P } from '../../../core/identity/permissions'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { combineQueries } from '../shared/operations-data'
import { RecipeBranchPanel } from './recipe-branch-panel'
import { RecipePublishForm, type SendRecipe } from './recipe-publish-form'
import { RecipeLines, RecipeVersions } from './recipe-version'

/** What the page says about its subject: a size of an item, or a modifier. */
interface Target {
  title: string
  description: string
  /** Shown while the subject has no company recipe. */
  none: string
}

const VARIANT_TEXT = {
  description: 'Định lượng cho một ly, theo đơn vị cơ bản của nguyên liệu.',
  none: 'Cỡ món này chưa bán được tại chi nhánh cho đến khi có công thức.',
}
const MODIFIER_TEXT = {
  description: 'Định lượng trừ thêm mỗi lần tùy chọn được chọn, cộng với công thức của món.',
  none: 'Chưa có công thức công ty. Tùy chọn vẫn bán được; khi pha chỉ trừ nguyên liệu theo công thức riêng của chi nhánh, nếu có.',
}

/** The size or the modifier the page is for, looked up in the company menu. */
function findTarget(menu: GetMenuResponse | undefined, variantId: string | undefined, modifierId: string | undefined): Target | undefined {
  if (modifierId) {
    for (const group of menu?.modifierGroups ?? []) {
      const modifier = group.modifiers.find((m) => m.id === modifierId)
      if (modifier) return { title: `Công thức tùy chọn: ${group.name} · ${modifier.name}`, ...MODIFIER_TEXT }
    }
    return undefined
  }
  for (const item of menu?.items ?? []) {
    const variant = item.variants.find((v) => v.id === variantId)
    if (variant) return { title: `Công thức: ${[item.name, variant.name].filter(Boolean).join(' · ')}`, ...VARIANT_TEXT }
  }
  return undefined
}

/**
 * The company recipe of a size or a modifier: the current version, read-only, publishing the next one (PublishRecipe,
 * PublishModifierRecipe), every earlier version (GetRecipeHistory) and the recipe at a branch. A version never
 * changes; preparation from then on deducts the new one, and earlier consumption keeps the version it used.
 */
@Component({
  selector: 'vs-recipe-editor-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    NzButtonModule,
    DateTime,
    PageHeader,
    Panel,
    QueryState,
    EmptyState,
    RecipeBranchPanel,
    RecipeLines,
    RecipePublishForm,
    RecipeVersions,
  ],
  template: `
    <vs-query-state [query]="loading">
      <ng-template>
        @if (target(); as t) {
          <vs-page-header [title]="t.title" [description]="t.description">
            <a vsActions nz-button routerLink="/operations/recipes">Quay lại</a>
          </vs-page-header>
          <div class="space-y-4">
            <vs-panel [title]="current() ? 'Phiên bản hiện hành ' + current()?.version : 'Chưa có công thức'">
              @if (current(); as recipe) {
                <p class="px-4 pt-3 text-body-sm text-muted">Ban hành lúc <vs-date-time [value]="recipe.publishedAt" /></p>
                <vs-recipe-lines [recipe]="recipe" caption="Phiên bản hiện hành" />
              } @else {
                <p class="p-4 text-body-md text-muted">{{ t.none }}</p>
              }
            </vs-panel>

            @if (canPublish()) {
              <vs-panel
                title="Ban hành phiên bản mới"
                description="Áp dụng từ lần pha tiếp theo. Nhập số thập phân bằng dấu phẩy, ví dụ 0,018 kg. Bỏ chọn một hình thức phục vụ để dòng không áp dụng cho hình thức đó."
              >
                <vs-recipe-publish-form
                  [target]="targetKey()"
                  [start]="current()"
                  [send]="send"
                  [submitLabel]="'Ban hành phiên bản ' + ((current()?.version ?? 0) + 1)"
                />
              </vs-panel>
            }

            @if (versions().length > 0) {
              <vs-panel
                title="Lịch sử phiên bản"
                description="Phiên bản đã ban hành không thay đổi. Lần pha đã trừ kho giữ phiên bản đã dùng."
              >
                <vs-recipe-versions [versions]="versions()" [effectiveId]="current()?.id" label="Phiên bản của công ty" />
              </vs-panel>
            }

            @if (canSeeBranches()) {
              <vs-recipe-branch-panel
                [subject]="subject()"
                [branch]="branch()"
                [companyRecipe]="!!current()"
                [mayDiffer]="!!current() || !!modifierId()"
              />
            }
          </div>
        } @else {
          <vs-empty-state
            [title]="modifierId() ? 'Không tìm thấy tùy chọn' : 'Không tìm thấy cỡ món'"
            description="Không có trong thực đơn của công ty."
          />
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class RecipeEditorPage {
  private readonly currentUser = inject(CurrentUser)
  /**
   * The route's parameters, not bound inputs: input binding also binds query parameters, so `?modifierId=` on a size's
   * address would switch the page to a modifier.
   */
  private readonly params = toSignal(inject(ActivatedRoute).paramMap, { requireSync: true })
  /** The size, at `operations/recipes/:variantId`. */
  protected readonly variantId = computed(() => this.params().get('variantId') ?? undefined)
  /** The modifier, at `operations/recipes/modifiers/:modifierId`. */
  protected readonly modifierId = computed(() => this.params().get('modifierId') ?? undefined)
  /** The `branch` query parameter: the branch whose recipe is shown below. */
  readonly branch = input<string>()

  protected readonly subject = computed((): RecipeSubject['subject'] => {
    const modifierId = this.modifierId()
    return modifierId ? { case: 'modifierId', value: modifierId } : { case: 'variantId', value: this.variantId() ?? '' }
  })
  protected readonly targetKey = computed(() => `${this.subject().case}:${this.subject().value}`)
  /** Company recipes are published at Global (`operations.recipes.manage` held at a branch is for its own recipes). */
  protected readonly canPublish = computed(
    () => hasGlobalPermission(this.currentUser.permissions(), P.recipesManage) && this.currentUser.can(P.ingredientsRead),
  )
  protected readonly canSeeBranches = computed(() => this.currentUser.can(P.branchesRead))

  private readonly menu = injectQuery(() => ({ method: MenuService.method.getMenu, input: {} }))
  protected readonly target = computed(() => findTarget(this.menu.data(), this.variantId(), this.modifierId()))
  /** Read once the menu has the size or modifier: an address naming neither is not sent to the server. */
  private readonly history = injectQuery(() =>
    this.target() ? { method: RecipeService.method.getRecipeHistory, input: { subject: { subject: this.subject() } } } : null,
  )
  private readonly publishVariant = injectMutation(RecipeService.method.publishRecipe)
  private readonly publishModifier = injectMutation(RecipeService.method.publishModifierRecipe)
  protected readonly loading = combineQueries(this.menu, this.history)

  /** The version in force: `null` without one, `undefined` until the history has loaded. */
  protected readonly current = computed(() => {
    const history = this.history.data()
    return history ? (history.effective ?? null) : undefined
  })
  protected readonly versions = computed(() => this.history.data()?.versions ?? [])

  protected readonly send: SendRecipe = async (lines, idempotencyKey) => {
    const modifierId = this.modifierId()
    const response = modifierId
      ? await this.publishModifier.mutate({ modifierId, lines, idempotencyKey })
      : await this.publishVariant.mutate({ variantId: this.variantId() ?? '', lines, idempotencyKey })
    return response.recipe
  }
}
