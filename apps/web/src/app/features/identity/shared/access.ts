import { ChangeDetectionStrategy, Component, computed, effect, inject, input } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { type FieldTree, FormField } from '@angular/forms/signals'
import { type EffectivePermission, GrantSource, type Scope, ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { grantSourceLabel, permissionLabel, roleNameLabel, scopeKindLabel } from '../../../core/identity/labels'
import { QueryClient } from '../../../core/query/query-client'
import { describedBy, Expiry, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { injectAccessLookups } from './access-lookups'

/** Refreshes everything that a change to a user's access can affect. */
export function injectRefreshAccess(): () => void {
  const client = inject(QueryClient)
  return () => {
    client.invalidate(UserService, RoleService, PermissionService, AuthService)
  }
}

/**
 * The system-wide scope. A new assignment or grant is system-wide or at one
 * active branch (ADR 0014); warehouse and resource scopes have no registry, so
 * the forms never offer them.
 */
export const GLOBAL_SCOPE = { kind: ScopeKind.GLOBAL } as const

/** The scope chosen in an access form; empty until one is. */
export type ScopeChoice = '' | 'global' | 'branch'

/** The scope sent for a choice: system-wide only when that was chosen. */
export function scopeOf(choice: ScopeChoice, branchId: string): { kind: ScopeKind; resourceId?: string } {
  return choice === 'global' ? GLOBAL_SCOPE : { kind: ScopeKind.BRANCH, resourceId: branchId }
}

/** What the server answers when a branch refuses the grant (InvalidArgument), in words. */
export const SCOPE_REFUSED = {
  [Code.InvalidArgument]:
    'Không cấp được theo phạm vi này. Chỉ quyền vận hành tại chi nhánh mới cấp theo chi nhánh, và chi nhánh phải đang hoạt động.',
}

/** The active branches an access form can name, and whether the user may list them at all. */
function injectGrantableBranches() {
  const lookups = injectAccessLookups()
  lookups.needBranches()
  const query = lookups.branches
  return {
    query,
    branches: computed(() => (query.data()?.branches ?? []).filter((branch) => branch.active)),
    listable: computed(() => lookups.mayListBranches() && !query.isError()),
  }
}

/**
 * The scope of a new role assignment or permission grant: "Toàn hệ thống" or "Chi nhánh" with the branch. A Global
 * grant covers every branch, including branches added later. Only operations permissions that apply at a branch can
 * be granted there (`branchAllowed`), as the server's branch registry decides. Neither is chosen in advance: a grant for
 * every branch is a decision.
 */
@Component({
  selector: 'vs-scope-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, FormFieldFrame],
  host: { class: 'contents' },
  template: `
    <vs-form-field label="Phạm vi" [for]="id() + '-scope'" [required]="true" [error]="scopeError()" [hint]="hint()">
      <select
        [id]="id() + '-scope'"
        class="vs-native-select w-full"
        [formField]="scope()"
        [attr.aria-invalid]="!!scopeError()"
        [attr.aria-describedby]="describedBy(id() + '-scope', scopeError(), hint())"
      >
        <option value="">Chọn phạm vi</option>
        <option value="global">Toàn hệ thống</option>
        <option value="branch" [disabled]="!branchAllowed() || !grantable.listable()">Chi nhánh</option>
      </select>
    </vs-form-field>
    @if (scope()().value() === 'branch') {
      <vs-form-field label="Chi nhánh" [for]="id() + '-branch'" [required]="true" [error]="branchError()">
        <select
          [id]="id() + '-branch'"
          class="vs-native-select w-full"
          [formField]="branch()"
          [attr.aria-invalid]="!!branchError()"
          [attr.aria-describedby]="describedBy(id() + '-branch', branchError())"
        >
          <option value="">Chọn chi nhánh</option>
          @for (b of grantable.branches(); track b.id) {
            <option [value]="b.id">{{ b.code }} · {{ b.name }}</option>
          }
        </select>
      </vs-form-field>
    }
  `,
})
export class ScopeField {
  readonly id = input.required<string>()
  readonly scope = input.required<FieldTree<string>>()
  readonly branch = input.required<FieldTree<string>>()
  /** The chosen role or permission may be granted at a branch. */
  readonly branchAllowed = input(true)
  protected readonly grantable = injectGrantableBranches()
  protected readonly describedBy = describedBy
  protected readonly scopeError = () => shownError(this.scope()())
  protected readonly branchError = () => shownError(this.branch()())
  protected readonly hint = computed(() => {
    const scope = this.scope()().value()
    if (scope === '') return undefined
    if (scope === 'branch') return 'Chỉ áp dụng tại chi nhánh đã chọn.'
    if (!this.branchAllowed()) return 'Vai trò hoặc quyền này chỉ cấp được toàn hệ thống.'
    return 'Áp dụng tại mọi chi nhánh, kể cả chi nhánh thêm sau.'
  })
}

@Component({
  selector: 'vs-scope-label',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTagModule],
  host: { class: 'inline-flex flex-wrap items-center gap-1.5' },
  template: `
    <nz-tag>{{ label() }}</nz-tag>
    @if (target()) {
      <span class="text-body-sm text-muted">{{ target() }}</span>
    }
  `,
})
export class ScopeLabel {
  readonly scope = input<Scope | undefined>()
  private readonly lookups = injectAccessLookups()
  /** Branch scopes are shown by the branch's code and name, when the user may list branches. */
  private readonly branches = this.lookups.branches

  constructor() {
    // The page's one branch list is asked for by the first label that shows a branch.
    effect(() => {
      if (this.scope()?.kind === ScopeKind.BRANCH) this.lookups.needBranches()
    })
  }
  protected readonly label = computed(() => scopeKindLabel(this.scope()?.kind ?? ScopeKind.UNSPECIFIED))
  protected readonly target = computed(() => {
    const scope = this.scope()
    const branch = scope?.kind === ScopeKind.BRANCH ? this.branches.data()?.branches.find((b) => b.id === scope.resourceId) : undefined
    if (branch) return `${branch.code} · ${branch.name}`
    // A scope whose target cannot be named (a branch the user may not list, a warehouse or resource scope) says so,
    // never its identifier.
    return scope?.resourceId ? 'Không xem được tên' : ''
  })
}

@Component({
  selector: 'vs-source-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTagModule],
  host: { class: 'inline-flex flex-wrap items-center gap-1.5' },
  template: `
    <nz-tag [nzColor]="source() === role ? 'green' : 'blue'">{{ label(source()) }}</nz-tag>
    @if (displayName()) {
      <span class="text-body-sm text-muted">{{ displayName() }}</span>
    }
  `,
})
export class SourceBadge {
  readonly source = input.required<GrantSource>()
  readonly name = input<string>()
  protected readonly role = GrantSource.ROLE
  protected readonly label = grantSourceLabel
  /** A role grant names its role (the built-in one in Vietnamese); the name of any other source shows as it is. */
  protected readonly displayName = computed(() => {
    const name = this.name() ?? ''
    return this.source() === GrantSource.ROLE ? roleNameLabel(name) : name
  })
}

/** Effective permissions with their scope and the grant that conferred them. */
@Component({
  selector: 'vs-effective-permissions-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTableModule, Expiry, EmptyState, ScopeLabel, SourceBadge, TableScroll],
  template: `
    <div>
      <vs-table-scroll>
        <nz-table
          #table
          class="block min-w-160"
          [nzData]="permissions()"
          [nzFrontPagination]="false"
          [nzShowPagination]="false"
          [nzNoResult]="empty"
          nzSize="middle"
        >
          <caption class="sr-only">
            {{ label() }}
          </caption>
          <thead>
            <tr>
              <th>Quyền</th>
              <th>Nguồn</th>
              <th>Phạm vi</th>
              <th>Hết hạn</th>
            </tr>
          </thead>
          <tbody>
            @for (permission of table.data; track $index) {
              <tr>
                <td>{{ permissionLabel(permission.code) }}</td>
                <td><vs-source-badge [source]="permission.source" [name]="permission.sourceName" /></td>
                <td><vs-scope-label [scope]="permission.scope" /></td>
                <td><vs-expiry [value]="permission.expiresAt" /></td>
              </tr>
            }
          </tbody>
        </nz-table>
      </vs-table-scroll>
      <ng-template #empty><vs-empty-state [title]="emptyText()" /></ng-template>
    </div>
  `,
})
export class EffectivePermissionsTable {
  readonly permissions = input.required<readonly EffectivePermission[]>()
  readonly emptyText = input.required<string>()
  readonly label = input('Quyền hiệu lực')
  protected readonly permissionLabel = permissionLabel
}

/** Optional expiry of an assignment or grant, as a `datetime-local` value. */
@Component({
  selector: 'vs-expires-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, NzInputModule],
  host: { class: 'block space-y-1.5' },
  template: `
    <label [for]="id()" class="block text-label-lg text-foreground">Hết hạn <span class="text-muted">(không bắt buộc)</span></label>
    <input [id]="id()" type="datetime-local" nz-input class="tabular-nums" [formField]="field()" />
  `,
})
export class ExpiresField {
  readonly id = input.required<string>()
  readonly field = input.required<FieldTree<string>>()
}
