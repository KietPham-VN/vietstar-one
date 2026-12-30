import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { RouterLink } from '@angular/router'
import { type PermissionGrant, PermissionService } from '@vietstar/api-client/identity/permissions'
import { type RoleAssignment, RoleService } from '@vietstar/api-client/identity/roles'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { permissionLabel, roleNameLabel } from '../../../core/identity/labels'
import { P } from '../../../core/identity/permissions'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { DetailLink } from '../../../shared/ui/detail-link'
import { DateTime } from '../../../shared/ui/form-field'
import { Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { injectRefreshAccess, ScopeLabel } from '../shared/access'
import { Expiry } from '../shared/expiry'
import { AssignRoleForm, GrantPermissionForm } from './grant-forms'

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
    DetailLink,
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
      <vs-query-state [query]="assignments" [compact]="true" [skeleton]="{ columns: 5, rows: 2 }">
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
                  <th class="text-right"><span class="sr-only">Thao tác</span></th>
                </tr>
              </thead>
              <tbody>
                @for (assignment of roles.data; track assignment.id) {
                  <tr>
                    <td>
                      <a [routerLink]="['/admin/roles', assignment.roleId]" class="text-label-lg text-primary hover:underline">{{
                        assignment.roleName ? roleName(assignment.roleName) : 'Vai trò không rõ tên'
                      }}</a>
                    </td>
                    <td><vs-scope-label [scope]="assignment.scope" /></td>
                    <td><vs-date-time [value]="assignment.grantedAt" /></td>
                    <td><vs-expiry [value]="assignment.expiresAt" /></td>
                    <td class="text-right">
                      <div class="flex items-center justify-end gap-2">
                        <vs-detail-link
                          [link]="['/admin/roles', assignment.roleId]"
                          [name]="assignment.roleName ? roleName(assignment.roleName) : 'vai trò không rõ tên'"
                        />
                        @if (canAssign()) {
                          <button nz-button nzDanger nzSize="small" type="button" (click)="removing.open(assignment)">Gỡ</button>
                        }
                      </div>
                    </td>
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
