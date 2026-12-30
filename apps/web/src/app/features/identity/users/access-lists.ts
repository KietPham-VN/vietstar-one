import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core'
import { RouterLink } from '@angular/router'
import type { PermissionGrant } from '@vietstar/api-client/identity/permissions'
import type { RoleAssignment } from '@vietstar/api-client/identity/roles'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { permissionLabel, roleNameLabel } from '../../../core/identity/labels'
import { DetailLink } from '../../../shared/ui/detail-link'
import { DateTime } from '../../../shared/ui/form-field'
import { injectNarrowerThan } from '../../../shared/ui/narrow'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { ScopeLabel } from '../shared/access'
import { Expiry } from '../shared/expiry'

// What a user was given, as tables; below 768 px, where a table hides its last column, as cards with the same actions.

/** Where a role or permission applies, since when and until when: the facts of a card. */
@Component({
  selector: 'vs-given-facts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DateTime, Expiry, ScopeLabel],
  host: { class: 'block' },
  template: `
    <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-body-sm">
      <dt class="text-muted">Phạm vi</dt>
      <dd><vs-scope-label [scope]="given().scope" /></dd>
      <dt class="text-muted">Ngày cấp</dt>
      <dd><vs-date-time [value]="given().grantedAt" /></dd>
      <dt class="text-muted">Hết hạn</dt>
      <dd><vs-expiry [value]="given().expiresAt" /></dd>
    </dl>
  `,
})
export class GivenFacts {
  readonly given = input.required<RoleAssignment | PermissionGrant>()
}

/** The roles assigned to a user. */
@Component({
  selector: 'vs-role-assignments',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    RouterLink,
    NzButtonModule,
    NzTableModule,
    DateTime,
    DetailLink,
    EmptyState,
    Expiry,
    GivenFacts,
    ScopeLabel,
    TableScroll,
  ],
  host: { class: 'block' },
  template: `
    @if (narrow()) {
      <ul class="divide-y divide-border" aria-label="Vai trò được gán">
        @for (assignment of assignments(); track assignment.id) {
          <li class="space-y-2 p-4">
            <div><ng-container [ngTemplateOutlet]="role" [ngTemplateOutletContext]="{ $implicit: assignment }" /></div>
            <vs-given-facts [given]="assignment" />
            <!-- The first word starts at the edge of the text above it. -->
            <div class="-ml-2 flex items-center gap-2">
              <ng-container [ngTemplateOutlet]="actions" [ngTemplateOutletContext]="{ $implicit: assignment }" />
            </div>
          </li>
        } @empty {
          <li><ng-container [ngTemplateOutlet]="empty" /></li>
        }
      </ul>
    } @else {
      <vs-table-scroll>
        <nz-table
          #table
          [nzData]="assignments()"
          [nzFrontPagination]="false"
          [nzShowPagination]="false"
          [nzNoResult]="empty"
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
            @for (assignment of table.data; track assignment.id) {
              <tr>
                <td><ng-container [ngTemplateOutlet]="role" [ngTemplateOutletContext]="{ $implicit: assignment }" /></td>
                <td><vs-scope-label [scope]="assignment.scope" /></td>
                <td><vs-date-time [value]="assignment.grantedAt" /></td>
                <td><vs-expiry [value]="assignment.expiresAt" /></td>
                <td class="text-right">
                  <div class="flex items-center justify-end gap-2">
                    <ng-container [ngTemplateOutlet]="actions" [ngTemplateOutletContext]="{ $implicit: assignment }" />
                  </div>
                </td>
              </tr>
            }
          </tbody>
        </nz-table>
      </vs-table-scroll>
    }
    <ng-template #role let-assignment>
      <a [routerLink]="['/admin/roles', assignment.roleId]" class="text-label-lg text-primary hover:underline">{{
        assignment.roleName ? roleName(assignment.roleName) : 'Vai trò không rõ tên'
      }}</a>
    </ng-template>
    <ng-template #actions let-assignment>
      <vs-detail-link
        [link]="['/admin/roles', assignment.roleId]"
        [name]="assignment.roleName ? roleName(assignment.roleName) : 'vai trò không rõ tên'"
      />
      @if (removable()) {
        <button nz-button nzDanger nzSize="small" type="button" (click)="remove.emit(assignment)">Gỡ</button>
      }
    </ng-template>
    <ng-template #empty><vs-empty-state title="Người dùng chưa được gán vai trò nào." /></ng-template>
  `,
})
export class RoleAssignments {
  readonly assignments = input.required<readonly RoleAssignment[]>()
  readonly removable = input.required<boolean>()
  readonly remove = output<RoleAssignment>()
  protected readonly narrow = injectNarrowerThan('md')
  protected readonly roleName = roleNameLabel
}

/** The permissions granted to a user apart from any role. */
@Component({
  selector: 'vs-direct-grants',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, NzButtonModule, NzTableModule, DateTime, EmptyState, Expiry, GivenFacts, ScopeLabel, TableScroll],
  host: { class: 'block' },
  template: `
    @if (narrow()) {
      <ul class="divide-y divide-border" aria-label="Quyền cấp trực tiếp">
        @for (grant of grants(); track grant.id) {
          <li class="space-y-2 p-4">
            <div class="text-label-lg">{{ permissionLabel(grant.code) }}</div>
            <vs-given-facts [given]="grant" />
            @if (revocable()) {
              <button nz-button nzDanger nzSize="small" type="button" (click)="revoke.emit(grant)">Thu hồi</button>
            }
          </li>
        } @empty {
          <li><ng-container [ngTemplateOutlet]="empty" /></li>
        }
      </ul>
    } @else {
      <vs-table-scroll>
        <nz-table #table [nzData]="grants()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
          <caption class="sr-only">
            Quyền cấp trực tiếp
          </caption>
          <thead>
            <tr>
              <th>Quyền</th>
              <th>Phạm vi</th>
              <th>Ngày cấp</th>
              <th>Hết hạn</th>
              @if (revocable()) {
                <th class="text-right"><span class="sr-only">Thao tác</span></th>
              }
            </tr>
          </thead>
          <tbody>
            @for (grant of table.data; track grant.id) {
              <tr>
                <td>{{ permissionLabel(grant.code) }}</td>
                <td><vs-scope-label [scope]="grant.scope" /></td>
                <td><vs-date-time [value]="grant.grantedAt" /></td>
                <td><vs-expiry [value]="grant.expiresAt" /></td>
                @if (revocable()) {
                  <td class="text-right">
                    <button nz-button nzDanger nzSize="small" type="button" (click)="revoke.emit(grant)">Thu hồi</button>
                  </td>
                }
              </tr>
            }
          </tbody>
        </nz-table>
      </vs-table-scroll>
    }
    <ng-template #empty><vs-empty-state title="Không có quyền nào được cấp trực tiếp." /></ng-template>
  `,
})
export class DirectGrants {
  readonly grants = input.required<readonly PermissionGrant[]>()
  readonly revocable = input.required<boolean>()
  readonly revoke = output<PermissionGrant>()
  protected readonly narrow = injectNarrowerThan('md')
  protected readonly permissionLabel = permissionLabel
}
