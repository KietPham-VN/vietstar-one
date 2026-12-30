import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core'
import type { Timestamp } from '@bufbuild/protobuf/wkt'
import { disabled, form, FormField, submit, validate } from '@angular/forms/signals'
import { type PermissionGrant, PermissionService } from '@vietstar/api-client/identity/permissions'
import { type RoleAssignment, RoleService } from '@vietstar/api-client/identity/roles'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { timestampFromLocalInput } from '../../../core/format/format'
import { requiredError } from '../../../core/format/validation'
import { permissionLabel, roleDescriptionLabel, roleNameLabel } from '../../../core/identity/labels'
import { branchable, P } from '../../../core/identity/permissions'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { injectNarrowerThan } from '../../../shared/ui/narrow'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { injectPermissionCatalog } from '../shared/access-lookups'
import { ExpiresField, injectRefreshAccess, SCOPE_REFUSED, type ScopeChoice, ScopeField, scopeOf } from '../shared/access'
import { DirectGrants, RoleAssignments } from './access-lists'

const message = (text: string | undefined) => (text ? { kind: 'invalid', message: text } : undefined)

const EMPTY = { choice: '', expiresAt: '', scope: '' as ScopeChoice, branchId: '' }

/**
 * One assign-role or grant-permission form: a required choice, its scope (system-wide or one active branch, ADR 0014)
 * and an optional expiry.
 */
abstract class GrantForm {
  private readonly values = signal({ ...EMPTY })
  protected readonly model = form(this.values, (path) => {
    validate(path.choice, ({ value }) => message(requiredError(value())))
    disabled(path.choice, { when: () => this.optionsLoading() })
    validate(path.branchId, ({ value, valueOf }) => message(valueOf(path.scope) === 'branch' ? requiredError(value()) : undefined))
    validate(path.scope, ({ value }) => message(requiredError(value())))
  })
  protected readonly choice = computed(() => this.values().choice)
  protected readonly choiceError = () => shownError(this.model.choice())
  protected readonly describedBy = describedBy
  protected readonly scopeRefused = SCOPE_REFUSED
  /** Whether the choice made so far may be granted at a branch. */
  protected readonly choiceBranchable = computed(() => this.branchAllowed(this.choice()))

  constructor() {
    // Another role or permission: system-wide is set only where nothing else is possible, and one chosen for the role
    // before is not taken over.
    effect(() => {
      this.choice()
      const branchable = this.choiceBranchable()
      untracked(() => {
        this.values.update((values) => {
          if (!branchable) return { ...values, scope: 'global', branchId: '' }
          return values.scope === 'global' ? { ...values, scope: '' } : values
        })
      })
    })
  }

  /** While the choices load, the choice is disabled. */
  protected abstract optionsLoading(): boolean

  /** Whether the chosen role or permission can be granted at a branch (an empty choice can). */
  protected abstract branchAllowed(choice: string): boolean

  /** Validates (errors show once submitted), then runs `send` once at a time; a success empties the form. */
  protected submitWith(
    send: (choice: string, rest: { scope: ReturnType<typeof scopeOf>; expiresAt?: Timestamp }) => Promise<boolean>,
  ): void {
    // A disabled field counts as valid: nothing can be chosen before the choices arrive.
    if (this.optionsLoading()) return
    void submit(this.model, async () => {
      const { choice, expiresAt, scope, branchId } = this.values()
      if (await send(choice, { scope: scopeOf(scope, branchId), expiresAt: timestampFromLocalInput(expiresAt) })) {
        this.model().reset({ ...EMPTY })
      }
      return undefined
    })
  }
}

@Component({
  selector: 'vs-assign-role-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, NzButtonModule, ErrorAlert, ExpiresField, FormFieldFrame, ScopeField],
  template: `
    <form novalidate class="space-y-3 p-4" (submit)="$event.preventDefault(); save()">
      <h3 class="text-headline-sm text-foreground">Gán vai trò</h3>
      @if (assign.error()) {
        <vs-error-alert [error]="assign.error()" [overrides]="scopeRefused" />
      }
      @if (roles.error()) {
        <vs-error-alert [error]="roles.error()" />
      }
      <div class="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_1fr_auto]">
        <vs-form-field label="Vai trò" for="assign-role" [required]="true" [error]="choiceError()" [hint]="description()">
          <select
            id="assign-role"
            class="vs-native-select w-full"
            [formField]="model.choice"
            [attr.aria-invalid]="!!choiceError()"
            [attr.aria-describedby]="describedBy('assign-role', choiceError(), description())"
          >
            <option value="">Chọn vai trò</option>
            @for (role of roles.data()?.roles ?? []; track role.id) {
              <option [value]="role.id">{{ role.name }}</option>
            }
          </select>
        </vs-form-field>
        <vs-scope-field id="assign" [scope]="model.scope" [branch]="model.branchId" [branchAllowed]="choiceBranchable()" />
        <vs-expires-field id="assign-expires" [field]="model.expiresAt" />
        <button nz-button nzType="primary" type="submit" class="xl:mt-[22px]" [nzLoading]="model().submitting()">Gán vai trò</button>
      </div>
    </form>
  `,
})
export class AssignRoleForm extends GrantForm {
  readonly userId = input.required<string>()
  private readonly notify = inject(NzMessageService)
  private readonly refresh = injectRefreshAccess()
  protected readonly roles = injectQuery(() => ({ method: RoleService.method.listRoles, input: {} }))
  protected readonly assign = injectMutation(RoleService.method.assignRole)
  /** What the chosen role is for. */
  protected readonly description = computed(() => {
    const role = this.role(this.choice())
    return role && roleDescriptionLabel(role)
  })

  protected optionsLoading(): boolean {
    return this.roles.isPending()
  }

  private role(id: string) {
    return this.roles.data()?.roles.find((candidate) => candidate.id === id)
  }

  protected branchAllowed(roleId: string): boolean {
    const role = this.role(roleId)
    return !role || role.permissionCodes.every(branchable)
  }

  protected save(): void {
    this.submitWith(async (roleId, rest) => {
      try {
        await this.assign.mutate({ userId: this.userId(), roleId, ...rest })
      } catch {
        return false
      }
      this.notify.success('Đã gán vai trò.')
      this.refresh()
      return true
    })
  }
}

@Component({
  selector: 'vs-grant-permission-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, NzButtonModule, ErrorAlert, ExpiresField, FormFieldFrame, ScopeField],
  template: `
    <form novalidate class="space-y-3 p-4" (submit)="$event.preventDefault(); save()">
      <h3 class="text-headline-sm text-foreground">Cấp quyền</h3>
      @if (grant.error()) {
        <vs-error-alert [error]="grant.error()" [overrides]="scopeRefused" />
      }
      @if (catalog.error()) {
        <vs-error-alert [error]="catalog.error()" />
      }
      <div class="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_1fr_auto]">
        <vs-form-field label="Quyền" for="grant-code" [required]="true" [error]="choiceError()">
          <select
            id="grant-code"
            class="vs-native-select w-full"
            [formField]="model.choice"
            [attr.aria-invalid]="!!choiceError()"
            [attr.aria-describedby]="describedBy('grant-code', choiceError())"
          >
            <option value="">Chọn quyền</option>
            @for (permission of catalog.data()?.permissions ?? []; track permission.code) {
              <option [value]="permission.code">{{ permissionLabel(permission.code) }}</option>
            }
          </select>
        </vs-form-field>
        <vs-scope-field id="grant" [scope]="model.scope" [branch]="model.branchId" [branchAllowed]="choiceBranchable()" />
        <vs-expires-field id="grant-expires" [field]="model.expiresAt" />
        <button nz-button nzType="primary" type="submit" class="xl:mt-[22px]" [nzLoading]="model().submitting()">Cấp quyền</button>
      </div>
    </form>
  `,
})
export class GrantPermissionForm extends GrantForm {
  readonly userId = input.required<string>()
  private readonly notify = inject(NzMessageService)
  private readonly refresh = injectRefreshAccess()
  protected readonly catalog = injectPermissionCatalog()
  protected readonly grant = injectMutation(PermissionService.method.grantPermission)
  protected readonly permissionLabel = permissionLabel

  protected optionsLoading(): boolean {
    return this.catalog.isPending()
  }

  protected branchAllowed(code: string): boolean {
    return !code || branchable(code)
  }

  protected save(): void {
    this.submitWith(async (code, rest) => {
      try {
        await this.grant.mutate({ userId: this.userId(), code, ...rest })
      } catch {
        return false
      }
      this.notify.success('Đã cấp quyền.')
      this.refresh()
      return true
    })
  }
}

/** Access tab: role assignments and direct permission grants, each with its form. */
@Component({
  selector: 'vs-user-access',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog, Panel, QueryState, AssignRoleForm, DirectGrants, GrantPermissionForm, RoleAssignments],
  host: { class: 'block space-y-4' },
  template: `
    <vs-panel title="Vai trò được gán">
      <vs-query-state [query]="assignments" [compact]="true" [skeleton]="{ columns: narrow() ? 1 : 5, rows: 2 }">
        <ng-template>
          <vs-role-assignments
            [assignments]="assignments.data()?.assignments ?? []"
            [removable]="canAssign()"
            (remove)="removing.open($event)"
          />
        </ng-template>
      </vs-query-state>
      @if (canAssign()) {
        <vs-assign-role-form class="block border-t border-border bg-surface-subtle" [userId]="userId()" />
      }
    </vs-panel>

    <vs-panel title="Quyền cấp trực tiếp">
      <vs-query-state [query]="grants" [compact]="true" [skeleton]="{ columns: narrow() ? 1 : canRevoke() ? 5 : 4, rows: 2 }">
        <ng-template>
          <vs-direct-grants [grants]="grants.data()?.grants ?? []" [revocable]="canRevoke()" (revoke)="revoking.open($event)" />
        </ng-template>
      </vs-query-state>
      @if (canGrant()) {
        <vs-grant-permission-form class="block border-t border-border bg-surface-subtle" [userId]="userId()" />
      }
    </vs-panel>

    <vs-confirm-dialog
      [open]="removing.isOpen()"
      title="Gỡ vai trò?"
      [description]="'Người dùng sẽ mất các quyền đến từ vai trò ' + roleName(removing.target()?.roleName ?? '') + '.'"
      confirmLabel="Gỡ"
      [destructive]="true"
      [pending]="remove.isPending()"
      [error]="remove.error()"
      (confirm)="confirmRemove()"
      (closed)="removing.close(); remove.reset()"
    />
    <vs-confirm-dialog
      [open]="revoking.isOpen()"
      title="Thu hồi quyền?"
      [description]="'Quyền “' + permissionLabel(revoking.target()?.code ?? '') + '” sẽ bị thu hồi khỏi người dùng.'"
      confirmLabel="Thu hồi"
      [destructive]="true"
      [pending]="revoke.isPending()"
      [error]="revoke.error()"
      (confirm)="confirmRevoke()"
      (closed)="revoking.close(); revoke.reset()"
    />
  `,
})
export class UserAccess {
  readonly userId = input.required<string>()
  private readonly current = inject(CurrentUser)
  private readonly refresh = injectRefreshAccess()
  protected readonly narrow = injectNarrowerThan('md')
  protected readonly canAssign = computed(() => this.current.can(P.rolesAssign))
  protected readonly canRevoke = computed(() => this.current.can(P.permissionsRevoke))
  protected readonly canGrant = computed(() => this.current.can(P.permissionsGrant))
  protected readonly permissionLabel = permissionLabel
  protected readonly roleName = roleNameLabel
  protected readonly assignments = injectQuery(() => ({ method: RoleService.method.listRoleAssignments, input: { userId: this.userId() } }))
  protected readonly grants = injectQuery(() => ({
    method: PermissionService.method.listPermissionGrants,
    input: { userId: this.userId() },
  }))
  protected readonly remove = injectMutation(RoleService.method.removeRoleAssignment)
  protected readonly revoke = injectMutation(PermissionService.method.revokePermission)
  protected readonly removing = new ConfirmTarget<RoleAssignment>()
  protected readonly revoking = new ConfirmTarget<PermissionGrant>()

  protected async confirmRemove(): Promise<void> {
    const target = this.removing.target()
    if (!target) return
    try {
      await this.remove.mutate({ assignmentId: target.id })
    } catch {
      return
    }
    this.removing.close()
    this.refresh()
  }

  protected async confirmRevoke(): Promise<void> {
    const target = this.revoking.target()
    if (!target) return
    try {
      await this.revoke.mutate({ grantId: target.id })
    } catch {
      return
    }
    this.revoking.close()
    this.refresh()
  }
}
