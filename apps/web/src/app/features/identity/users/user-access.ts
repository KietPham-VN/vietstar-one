import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { type PermissionGrant, PermissionService } from '@vietstar/api-client/identity/permissions'
import { type RoleAssignment, RoleService } from '@vietstar/api-client/identity/roles'
import { permissionLabel, roleNameLabel } from '../../../core/identity/labels'
import { P } from '../../../core/identity/permissions'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { injectNarrowerThan } from '../../../shared/ui/narrow'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { injectRefreshAccess } from '../shared/access'
import { DirectGrants, RoleAssignments } from './access-lists'
import { AssignRoleForm, GrantPermissionForm } from './grant-forms'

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
