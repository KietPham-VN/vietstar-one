import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { type EffectivePermission, GrantSource, type Scope, ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { grantSourceLabel, scopeKindLabel } from '../../../core/identity/labels'
import { invalidateServices } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { Expiry } from '../../../shared/ui/form-field'
import { EmptyState } from '../../../shared/ui/states'

/** Refreshes everything that a change to a user's access can affect. */
export function injectRefreshAccess(): () => Promise<void> {
  const client = inject(QueryClient)
  return () => invalidateServices(client, UserService, RoleService, PermissionService, AuthService)
}

export interface ScopeValue {
  kind: ScopeKind
  resourceId: string
  resourceType: string
}

/** Assignment and grant forms default to the global scope. */
export const GLOBAL_SCOPE: ScopeValue = { kind: ScopeKind.GLOBAL, resourceId: '', resourceType: '' }

export function toScopeInit(value: ScopeValue) {
  return value.kind === ScopeKind.GLOBAL
    ? { kind: ScopeKind.GLOBAL }
    : { kind: value.kind, resourceId: value.resourceId.trim(), resourceType: value.resourceType.trim() }
}

const SCOPE_KINDS = [ScopeKind.GLOBAL, ScopeKind.BRANCH, ScopeKind.WAREHOUSE, ScopeKind.RESOURCE] as const

/** Scope selector; defaults to global and warns that other kinds are rejected for now. */
@Component({
  selector: 'vs-scope-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzInputModule],
  host: { class: 'block space-y-3' },
  template: `
    <div class="space-y-1.5">
      <label [for]="idPrefix() + '-scope-kind'" class="block text-label-lg text-foreground">Phạm vi</label>
      <select
        [id]="idPrefix() + '-scope-kind'"
        class="vs-native-select w-full"
        [ngModel]="value().kind"
        (ngModelChange)="patch({ kind: +$event })"
      >
        @for (kind of kinds; track kind) {
          <option [ngValue]="kind">{{ label(kind) }}</option>
        }
      </select>
    </div>
    @if (value().kind !== global) {
      <p class="text-body-sm text-on-warning-container">
        Hiện máy chủ chỉ chấp nhận phạm vi toàn hệ thống; các phạm vi khác sẽ bị từ chối.
      </p>
      @if (value().kind === resource) {
        <div class="space-y-1.5">
          <label [for]="idPrefix() + '-scope-type'" class="block text-label-lg text-foreground">Loại tài nguyên</label>
          <input
            [id]="idPrefix() + '-scope-type'"
            nz-input
            class="font-mono"
            placeholder="repair.work_order"
            [ngModel]="value().resourceType"
            (ngModelChange)="patch({ resourceType: $event })"
          />
        </div>
      }
      <div class="space-y-1.5">
        <label [for]="idPrefix() + '-scope-id'" class="block text-label-lg text-foreground">Mã đối tượng</label>
        <input
          [id]="idPrefix() + '-scope-id'"
          nz-input
          class="font-mono"
          [ngModel]="value().resourceId"
          (ngModelChange)="patch({ resourceId: $event })"
        />
      </div>
    }
  `,
})
export class ScopeFields {
  readonly idPrefix = input.required<string>()
  readonly value = model.required<ScopeValue>()
  protected readonly kinds = SCOPE_KINDS
  protected readonly global = ScopeKind.GLOBAL
  protected readonly resource = ScopeKind.RESOURCE
  protected readonly label = scopeKindLabel

  protected patch(change: Partial<ScopeValue>): void {
    this.value.update((value) => ({ ...value, ...change }))
  }
}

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
              <td><code class="font-mono text-mono-sm">{{ permission.code }}</code></td>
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
}

/** Optional expiry of an assignment or grant, as a `datetime-local` value. */
@Component({
  selector: 'vs-expires-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzInputModule],
  host: { class: 'block space-y-1.5' },
  template: `
    <label [for]="id()" class="block text-label-lg text-foreground">Hết hạn <span class="text-muted">(không bắt buộc)</span></label>
    <input [id]="id()" type="datetime-local" nz-input class="tabular-nums" [ngModel]="value()" (ngModelChange)="value.set($event)" />
  `,
})
export class ExpiresField {
  readonly id = input.required<string>()
  readonly value = model.required<string>()
}
