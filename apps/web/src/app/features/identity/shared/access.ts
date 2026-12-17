import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { type FieldTree, FormField } from '@angular/forms/signals'
import { type EffectivePermission, GrantSource, type Scope, ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { grantSourceLabel, scopeKindLabel } from '../../../core/identity/labels'
import { permissionLabel } from '../../../core/identity/permissions'
import { QueryClient } from '../../../core/query/query-client'
import { Expiry } from '../../../shared/ui/form-field'
import { EmptyState } from '../../../shared/ui/states'

/** Refreshes everything that a change to a user's access can affect. */
export function injectRefreshAccess(): () => void {
  const client = inject(QueryClient)
  return () => {
    client.invalidate(UserService, RoleService, PermissionService, AuthService)
  }
}

/**
 * The scope of a new assignment or grant. The server accepts only the
 * system-wide scope (no branch, warehouse or resource registry exists), so the
 * forms offer no other.
 */
export const GLOBAL_SCOPE = { kind: ScopeKind.GLOBAL } as const

@Component({
  selector: 'vs-scope-label',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTagModule],
  host: { class: 'inline-flex flex-wrap items-center gap-1.5' },
  template: `
    <nz-tag>{{ label() }}</nz-tag>
    @if (target()) {
      <code class="font-mono text-mono-sm text-muted">{{ target() }}</code>
    }
  `,
})
export class ScopeLabel {
  readonly scope = input<Scope | undefined>()
  protected readonly label = computed(() => scopeKindLabel(this.scope()?.kind ?? ScopeKind.UNSPECIFIED))
  protected readonly target = computed(() => [this.scope()?.resourceType, this.scope()?.resourceId].filter(Boolean).join(':'))
}

@Component({
  selector: 'vs-source-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTagModule],
  host: { class: 'inline-flex flex-wrap items-center gap-1.5' },
  template: `
    <nz-tag [nzColor]="source() === role ? 'green' : 'blue'">{{ label(source()) }}</nz-tag>
    @if (name()) {
      <span class="text-body-sm text-muted">{{ name() }}</span>
    }
  `,
})
export class SourceBadge {
  readonly source = input.required<GrantSource>()
  readonly name = input<string>()
  protected readonly role = GrantSource.ROLE
  protected readonly label = grantSourceLabel
}

/** Effective permissions with their scope and the grant that conferred them. */
@Component({
  selector: 'vs-effective-permissions-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTableModule, Expiry, EmptyState, ScopeLabel, SourceBadge],
  template: `
    <div>
      <nz-table #table [nzData]="permissions()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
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
