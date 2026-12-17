import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import type { Timestamp } from '@bufbuild/protobuf/wkt'
import { disabled, form, FormField, submit, validate } from '@angular/forms/signals'
import { RouterLink } from '@angular/router'
import { type PermissionGrant, PermissionService } from '@vietstar/api-client/identity/permissions'
import { type RoleAssignment, RoleService } from '@vietstar/api-client/identity/roles'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTableModule } from 'ng-zorro-antd/table'
import { timestampFromLocalInput } from '../../../core/format/format'
import { requiredError } from '../../../core/format/validation'
import { P, permissionLabel } from '../../../core/identity/permissions'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { DateTime, describedBy, Expiry, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { ExpiresField, GLOBAL_SCOPE, injectRefreshAccess, ScopeLabel } from '../shared/access'

const message = (text: string | undefined) => (text ? { kind: 'invalid', message: text } : undefined)

/** One assign-role or grant-permission form: a required choice and an optional expiry, in the system-wide scope. */
abstract class GrantForm {
  private readonly values = signal({ choice: '', expiresAt: '' })
  protected readonly model = form(this.values, (path) => {
    validate(path.choice, ({ value }) => message(requiredError(value())))
    disabled(path.choice, { when: () => this.optionsLoading() })
  })
  protected readonly choiceError = () => shownError(this.model.choice())
  protected readonly describedBy = describedBy

  /** While the choices load, the choice is disabled. */
  protected abstract optionsLoading(): boolean

  /** Validates (errors show once submitted), then runs `send` once at a time; a success empties the form. */
  protected submitWith(send: (choice: string, rest: { scope: typeof GLOBAL_SCOPE; expiresAt?: Timestamp }) => Promise<boolean>): void {
    // A disabled field counts as valid: nothing can be chosen before the choices arrive.
    if (this.optionsLoading()) return
    void submit(this.model, async () => {
      const { choice, expiresAt } = this.values()
      if (await send(choice, { scope: GLOBAL_SCOPE, expiresAt: timestampFromLocalInput(expiresAt) })) {
        this.model().reset({ choice: '', expiresAt: '' })
      }
      return undefined
    })
  }
}

@Component({
  selector: 'vs-assign-role-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField, NzButtonModule, ErrorAlert, ExpiresField, FormFieldFrame],
  template: `
    <form novalidate class="space-y-3 p-4" (submit)="$event.preventDefault(); save()">
      <h3 class="text-headline-sm text-foreground">Gán vai trò</h3>
      @if (assign.error()) {
        <vs-error-alert [error]="assign.error()" />
      }
      @if (roles.error()) {
        <vs-error-alert [error]="roles.error()" />
      }
      <div class="grid items-start gap-4 md:grid-cols-[1fr_1fr_auto]">
        <vs-form-field label="Vai trò" for="assign-role" [required]="true" [error]="choiceError()">
          <select
            id="assign-role"
            class="vs-native-select w-full"
            [formField]="model.choice"
            [attr.aria-invalid]="!!choiceError()"
            [attr.aria-describedby]="describedBy('assign-role', choiceError())"
          >
            <option value="">Chọn vai trò</option>
            @for (role of roles.data()?.roles ?? []; track role.id) {
              <option [value]="role.id">{{ role.name }}</option>
            }
          </select>
        </vs-form-field>
        <vs-expires-field id="assign-expires" [field]="model.expiresAt" />
        <button nz-button nzType="primary" type="submit" class="md:mt-[22px]" [nzLoading]="model().submitting()">Gán vai trò</button>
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

  protected optionsLoading(): boolean {
    return this.roles.isPending()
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
  imports: [FormField, NzButtonModule, ErrorAlert, ExpiresField, FormFieldFrame],
  template: `
    <form novalidate class="space-y-3 p-4" (submit)="$event.preventDefault(); save()">
      <h3 class="text-headline-sm text-foreground">Cấp quyền</h3>
      @if (grant.error()) {
        <vs-error-alert [error]="grant.error()" />
      }
      @if (catalog.error()) {
        <vs-error-alert [error]="catalog.error()" />
      }
      <div class="grid items-start gap-4 md:grid-cols-[1fr_1fr_auto]">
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
        <vs-expires-field id="grant-expires" [field]="model.expiresAt" />
        <button nz-button nzType="primary" type="submit" class="md:mt-[22px]" [nzLoading]="model().submitting()">Cấp quyền</button>
      </div>
    </form>
  `,
})
export class GrantPermissionForm extends GrantForm {
  readonly userId = input.required<string>()
  private readonly notify = inject(NzMessageService)
  private readonly refresh = injectRefreshAccess()
  protected readonly catalog = injectQuery(() => ({ method: PermissionService.method.listPermissions, input: {} }))
  protected readonly grant = injectMutation(PermissionService.method.grantPermission)
  protected readonly permissionLabel = permissionLabel

  protected optionsLoading(): boolean {
    return this.catalog.isPending()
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
  imports: [
    RouterLink,
    NzButtonModule,
    NzTableModule,
    ConfirmDialog,
    DateTime,
    Expiry,
    Panel,
    QueryState,
    EmptyState,
    ScopeLabel,
    AssignRoleForm,
    GrantPermissionForm,
  ],
  host: { class: 'block space-y-4' },
  template: `
    <vs-panel title="Vai trò được gán">
      <vs-query-state [query]="assignments" [compact]="true" [skeleton]="{ columns: 4, rows: 2 }">
        <ng-template>
          <div>
            <nz-table
              #roles
              [nzData]="assignments.data()?.assignments ?? []"
              [nzFrontPagination]="false"
              [nzShowPagination]="false"
              [nzNoResult]="noRoles"
              nzSize="middle"
            >
              <caption class="sr-only">
                Vai trò được gán
              </caption>
              <thead>
                <tr>
                  <th>Vai trò</th>
                  <th>Phạm vi</th>
                  <th>Ngày cấp</th>
                  <th>Hết hạn</th>
                  @if (canAssign()) {
                    <th class="text-right"><span class="sr-only">Thao tác</span></th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (assignment of roles.data; track assignment.id) {
                  <tr>
                    <td>
                      <a
                        [routerLink]="['/admin/roles', assignment.roleId]"
                        class="text-label-lg text-foreground hover:text-primary hover:underline"
                        >{{ assignment.roleName || assignment.roleId }}</a
                      >
                    </td>
                    <td><vs-scope-label [scope]="assignment.scope" /></td>
                    <td><vs-date-time [value]="assignment.grantedAt" /></td>
                    <td><vs-expiry [value]="assignment.expiresAt" /></td>
                    @if (canAssign()) {
                      <td class="text-right">
                        <button nz-button nzDanger nzSize="small" type="button" (click)="removing.open(assignment)">Gỡ</button>
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </nz-table>
            <ng-template #noRoles><vs-empty-state title="Người dùng chưa được gán vai trò nào." /></ng-template>
          </div>
        </ng-template>
      </vs-query-state>
      @if (canAssign()) {
        <vs-assign-role-form class="block border-t border-border bg-surface-subtle" [userId]="userId()" />
      }
    </vs-panel>

    <vs-panel title="Quyền cấp trực tiếp">
      <vs-query-state [query]="grants" [compact]="true" [skeleton]="{ columns: 4, rows: 2 }">
        <ng-template>
          <div>
            <nz-table
              #direct
              [nzData]="grants.data()?.grants ?? []"
              [nzFrontPagination]="false"
              [nzShowPagination]="false"
              [nzNoResult]="noGrants"
              nzSize="middle"
            >
              <caption class="sr-only">
                Quyền cấp trực tiếp
              </caption>
              <thead>
                <tr>
                  <th>Quyền</th>
                  <th>Phạm vi</th>
                  <th>Ngày cấp</th>
                  <th>Hết hạn</th>
                  @if (canRevoke()) {
                    <th class="text-right"><span class="sr-only">Thao tác</span></th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (grant of direct.data; track grant.id) {
                  <tr>
                    <td>{{ permissionLabel(grant.code) }}</td>
                    <td><vs-scope-label [scope]="grant.scope" /></td>
                    <td><vs-date-time [value]="grant.grantedAt" /></td>
                    <td><vs-expiry [value]="grant.expiresAt" /></td>
                    @if (canRevoke()) {
                      <td class="text-right">
                        <button nz-button nzDanger nzSize="small" type="button" (click)="revoking.open(grant)">Thu hồi</button>
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </nz-table>
            <ng-template #noGrants><vs-empty-state title="Không có quyền nào được cấp trực tiếp." /></ng-template>
          </div>
        </ng-template>
      </vs-query-state>
      @if (canGrant()) {
        <vs-grant-permission-form class="block border-t border-border bg-surface-subtle" [userId]="userId()" />
      }
    </vs-panel>

    <vs-confirm-dialog
      [open]="removing.isOpen()"
      title="Gỡ vai trò?"
      [description]="'Người dùng sẽ mất các quyền đến từ vai trò ' + (removing.target()?.roleName ?? '') + '.'"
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
  protected readonly canAssign = computed(() => this.current.can(P.rolesAssign))
  protected readonly canRevoke = computed(() => this.current.can(P.permissionsRevoke))
  protected readonly canGrant = computed(() => this.current.can(P.permissionsGrant))
  protected readonly permissionLabel = permissionLabel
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
