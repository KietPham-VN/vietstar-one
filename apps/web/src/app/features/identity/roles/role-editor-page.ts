import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core'
import { form, FormField, readonly, submit, validate } from '@angular/forms/signals'
import { Router, RouterLink } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { LucideLock, LucideTrash } from '@lucide/angular'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { type Role, RoleService } from '@vietstar/api-client/identity/roles'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { hasCode } from '../../../core/errors'
import { compareCodeUnits } from '../../../core/format/text'
import { requiredError } from '../../../core/format/validation'
import { signalFormBaseline } from '../../../core/forms/edit-baseline'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { TakenValue } from '../../../core/forms/taken-value'
import { askBeforeLeaving } from '../../../core/forms/unsaved-changes'
import { permissionLabel, roleDescriptionLabel, roleNameLabel } from '../../../core/identity/labels'
import { P } from '../../../core/identity/permissions'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { injectListAddress } from '../../../core/routing/list-address'
import { showRecordName } from '../../../core/routing/record-name'
import { CurrentUser } from '../../../core/session/current-user'
import { ChangedElsewhereAlert, ErrorAlert } from '../../../shared/ui/alerts'
import { BackLink } from '../../../shared/ui/back-link'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { injectFocusMistake } from '../../../shared/ui/focus-mistake'
import { describedBy, FormFieldFrame, shownError } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { PanelPlaceholder } from '../../../shared/ui/panel-placeholder'
import { QueryState } from '../../../shared/ui/query-state'
import { CRUD_ACTIONS } from './permission-catalog'
import { PermissionMatrix } from './permission-matrix'
import { extraPermissionCodes, roleReadOnly } from './role-access'
import { ROLE_TEMPLATES, type RoleTemplate, templateCodes } from './role-templates'

const message = (text: string | undefined) => (text ? { kind: 'invalid', message: text } : undefined)

interface RoleValues {
  name: string
  description: string
  permissionCodes: string[]
}

/** The codes in one order, so that a permission taken away and given back is no change. */
const ordered = (codes: readonly string[]) => codes.toSorted(compareCodeUnits)

const valuesOf = (role: Role): RoleValues => ({
  name: role.name,
  // A built-in role is read-only here, so its Vietnamese description is never sent back.
  description: role.system ? roleDescriptionLabel(role) : role.description,
  permissionCodes: ordered(role.permissionCodes),
})

/** Create (no `role`) or edit form: details plus the permission matrix over the server catalog. */
@Component({
  selector: 'vs-role-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormField,
    RouterLink,
    LucideLock,
    LucideTrash,
    NzAlertModule,
    NzButtonModule,
    NzInputModule,
    NzTagModule,
    ChangedElsewhereAlert,
    ConfirmDialog,
    ErrorAlert,
    FormFieldFrame,
    PageHeader,
    Panel,
    QueryState,
    PermissionMatrix,
  ],
  template: `
    <form novalidate class="block space-y-4" (submit)="$event.preventDefault(); save()">
      @if (role(); as role) {
        <vs-page-header [title]="roleNameLabel(role.name)" [description]="roleDescriptionLabel(role)">
          <ng-container vsMeta>
            @if (role.system) {
              <nz-tag nzColor="blue"><svg lucideLock class="mr-1 inline size-3" aria-hidden="true"></svg>Vai trò hệ thống</nz-tag>
            } @else {
              <nz-tag>Tùy chỉnh</nz-tag>
            }
          </ng-container>
          @if (canDelete()) {
            <button vsActions nz-button nzDanger type="button" (click)="deleting.open(true)">
              <svg lucideTrash class="size-4" aria-hidden="true"></svg>Xóa
            </button>
          }
        </vs-page-header>
        @if (role.system) {
          <nz-alert
            nzType="info"
            nzShowIcon
            nzMessage="Vai trò hệ thống"
            nzDescription="Vai trò này có sẵn, không sửa hay xóa được. Cần bộ quyền khác thì thêm một vai trò mới."
          />
        }
      }
      <vs-changed-elsewhere-alert [baseline]="baseline" />
      @if (mutationError()) {
        <vs-error-alert [error]="mutationError()" />
      }
      <fieldset class="min-w-0 space-y-4" [disabled]="creating()">
        @if (!role() && catalog.data(); as data) {
          <vs-panel
            title="Bắt đầu từ mẫu"
            description="Mẫu điền sẵn tên, mô tả và quyền tối thiểu của từng công việc. Xem lại trước khi tạo. Chủ cửa hàng gán toàn hệ thống; các vai trò khác gán theo chi nhánh."
          >
            <div class="flex flex-wrap gap-2 p-4" role="group" aria-label="Mẫu vai trò">
              @for (template of templates; track template.id) {
                <button
                  nz-button
                  nzSize="small"
                  type="button"
                  [attr.aria-pressed]="appliedTemplate() === template.id"
                  [nzType]="appliedTemplate() === template.id ? 'primary' : 'default'"
                  (click)="applyTemplate(template, data.permissions)"
                >
                  {{ template.name }}
                </button>
              }
            </div>
          </vs-panel>
        }
        <vs-panel title="Thông tin vai trò">
          <div class="grid gap-4 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <vs-form-field label="Tên" for="role-name" [required]="!readOnly()" [error]="nameError()">
              <input
                nz-input
                id="role-name"
                [formField]="model.name"
                [attr.aria-invalid]="!!nameError()"
                [attr.aria-describedby]="describedBy('role-name', nameError())"
              />
            </vs-form-field>
            <vs-form-field label="Mô tả" for="role-description">
              <textarea nz-input id="role-description" rows="2" class="min-h-9" [formField]="model.description"></textarea>
            </vs-form-field>
          </div>
        </vs-panel>
        <!-- Not a vs-panel: its hidden overflow would keep the matrix header from sticking to the window. -->
        <section class="rounded-md border border-border bg-surface" aria-labelledby="role-matrix-title">
          <div class="space-y-0.5 border-b border-border px-4 py-3">
            <h2 id="role-matrix-title" class="text-headline-sm text-foreground">Ma trận phân quyền</h2>
            <p class="m-0 text-body-sm text-muted">
              Ô đầu mỗi nhóm chọn hoặc bỏ cả nhóm; các ô còn lại chọn từng thao tác. Thao tác riêng của từng nhóm nằm sau cùng.
            </p>
          </div>
          @if (catalogDenied()) {
            <div class="px-4 pt-4" [class.pb-4]="!role()">
              <nz-alert nzType="warning" nzShowIcon nzMessage="Bạn không có quyền xem danh mục quyền." />
            </div>
          } @else {
            <vs-query-state [query]="catalog">
              <ng-template>
                @if (catalog.data()?.permissions; as permissions) {
                  @if (permissions.length === 0) {
                    <p class="p-4 text-body-md text-muted">Danh mục quyền trống.</p>
                  } @else {
                    <vs-permission-matrix
                      [permissions]="permissions"
                      [extra]="extra()"
                      [value]="values().permissionCodes"
                      [readOnly]="readOnly() || creating()"
                      (valueChange)="setCodes($event)"
                    />
                  }
                }
              </ng-template>
            </vs-query-state>
          }
          @if (catalog.isError() && !catalog.data()) {
            @if (role(); as role) {
              <div class="space-y-1.5 p-4">
                <p class="m-0 text-label-lg text-foreground">Quyền hiện có của vai trò</p>
                <div class="flex flex-wrap gap-1.5">
                  @for (code of role.permissionCodes; track code) {
                    <nz-tag>{{ permissionLabel(code) }}</nz-tag>
                  }
                </div>
              </div>
            }
          }
        </section>
      </fieldset>
      @if (!readOnly()) {
        <div class="flex justify-end gap-2">
          <a nz-button [routerLink]="list()">Hủy</a>
          <button nz-button nzType="primary" type="submit" [nzLoading]="model().submitting()" [disabled]="!catalog.data()">
            {{ role() ? 'Lưu' : 'Tạo vai trò' }}
          </button>
        </div>
      }
    </form>
    @if (role(); as role) {
      <vs-confirm-dialog
        [open]="deleting.isOpen()"
        title="Xóa vai trò?"
        [description]="'Vai trò ' + role.name + ' sẽ bị xóa vĩnh viễn. Không thể xóa vai trò đang được gán cho người dùng.'"
        confirmLabel="Xóa"
        [destructive]="true"
        [pending]="remove.isPending()"
        [error]="remove.error()"
        (confirm)="confirmRemove()"
        (closed)="deleting.close(); remove.reset()"
      />
    }
  `,
})
export class RoleForm {
  readonly role = input<Role>()
  private readonly current = inject(CurrentUser)
  private readonly router = inject(Router)
  protected readonly list = injectListAddress(() => '/admin/roles')
  private readonly queryClient = inject(QueryClient)
  private readonly notify = inject(NzMessageService)
  private readonly idempotency = new IdempotencyKey()
  protected readonly describedBy = describedBy
  protected readonly permissionLabel = permissionLabel
  protected readonly roleNameLabel = roleNameLabel
  protected readonly roleDescriptionLabel = roleDescriptionLabel
  protected readonly catalog = injectQuery(() => ({ method: PermissionService.method.listPermissions, input: {} }))
  protected readonly create = injectMutation(RoleService.method.createRole)
  protected readonly update = injectMutation(RoleService.method.updateRole)
  protected readonly remove = injectMutation(RoleService.method.deleteRole)
  protected readonly deleting = new ConfirmTarget<true>()
  protected readonly readOnly = computed(() => roleReadOnly(this.role(), (code) => this.current.can(code)))
  protected readonly canDelete = computed(() => {
    const role = this.role()
    return !!role && !role.system && this.current.can(P.rolesDelete)
  })
  protected readonly mutationError = computed(() => (this.role() ? this.update.error() : this.create.error()))
  protected readonly catalogDenied = computed(() => hasCode(this.catalog.error(), Code.PermissionDenied))
  protected readonly extra = computed(() =>
    extraPermissionCodes(
      this.role()?.permissionCodes ?? [],
      this.catalog.data()?.permissions.map((p) => p.code),
    ),
  )

  protected readonly values = signal<RoleValues>({ name: '', description: '', permissionCodes: [] })
  protected readonly model = form(this.values, (path) => {
    readonly(path, { when: () => this.readOnly() })
    validate(path.name, ({ value }) => message(requiredError(value())))
  })
  /** While a new role is stored nothing can be changed: it would be saved as a second role. */
  protected readonly creating = computed(() => !this.role() && this.model().submitting())
  protected readonly baseline = signalFormBaseline(this.values, this.model)
  private readonly focusMistake = injectFocusMistake()
  private readonly nameTaken = new TakenValue(() => this.values().name, 'Tên này đã được dùng cho một vai trò khác.')
  protected readonly nameError = () => shownError(this.model.name()) ?? this.nameTaken.error()

  constructor() {
    askBeforeLeaving(this.baseline.dirty)
    effect(() => {
      const role = this.role()
      untracked(() => {
        this.baseline.sync(role ? valuesOf(role) : { name: '', description: '', permissionCodes: [] }, role?.version ?? 0n)
      })
    })
  }

  protected readonly templates = ROLE_TEMPLATES
  protected readonly appliedTemplate = signal<string | null>(null)

  /** Fills the new role's form from a template (PBD-33); nothing is saved until "Tạo vai trò". */
  protected applyTemplate(template: RoleTemplate, catalog: readonly { code: string }[]): void {
    const permissionCodes = templateCodes(
      template,
      catalog.map((permission) => permission.code),
    )
    this.values.set({ name: template.name, description: template.description, permissionCodes: ordered(permissionCodes) })
    this.model.name().markAsDirty()
    this.model.permissionCodes().markAsDirty()
    this.appliedTemplate.set(template.id)
  }

  protected setCodes(codes: string[]): void {
    this.values.update((value) => ({ ...value, permissionCodes: ordered(codes) }))
    this.model.permissionCodes().markAsDirty()
  }

  private refresh(): void {
    this.queryClient.invalidate(RoleService, PermissionService, AuthService)
  }

  protected save(): void {
    // Without the catalog nobody sees which permissions the role would get.
    if (!this.catalog.data()) return
    const expectedVersion = this.baseline.version()
    void submit(this.model, async () => {
      const value = this.values()
      const input = {
        name: value.name.trim(),
        description: value.description.trim(),
        permissionCodes: value.permissionCodes,
      }
      const role = this.role()
      if (!role) {
        let roleId: string | undefined
        try {
          const created = await this.idempotency.run(fingerprintOf(input), (idempotencyKey) =>
            this.create.mutate({ ...input, idempotencyKey }),
          )
          roleId = created.role?.id
        } catch {
          this.nameTaken.settle(this.create, value.name)
          return undefined
        }
        this.baseline.saved(value, 0n, value)
        this.notify.success('Đã tạo vai trò.')
        this.refresh()
        await (roleId ? this.router.navigate(['/admin/roles', roleId]) : this.router.navigate(['/admin/roles']))
        return undefined
      }
      try {
        const { role: stored } = await this.update.mutate({ roleId: role.id, expectedVersion, ...input })
        if (stored) this.baseline.saved(valuesOf(stored), stored.version, value)
      } catch {
        return undefined
      } finally {
        this.nameTaken.settle(this.update, value.name)
      }
      this.notify.success('Đã lưu vai trò.')
      this.refresh()
      return undefined
    }).then(this.focusMistake)
  }

  protected async confirmRemove(): Promise<void> {
    const role = this.role()
    if (!role) return
    try {
      await this.remove.mutate({ roleId: role.id, expectedVersion: role.version })
    } catch {
      return
    }
    this.deleting.close()
    // The role is gone, and the changes to it.
    this.baseline.discard()
    this.refresh()
    await this.router.navigateByUrl(this.list())
  }
}

/** `/admin/roles/new` (no roleId) and `/admin/roles/:roleId`. */
@Component({
  selector: 'vs-role-editor-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BackLink, PageHeader, PanelPlaceholder, QueryState, RoleForm],
  template: `
    <vs-back-link to="/admin/roles" label="Vai trò &amp; phân quyền" />
    @if (roleId(); as roleId) {
      <!-- The form brings the role's own header, with its actions. -->
      @if (!roleQuery.data()) {
        <vs-page-header title="Chi tiết vai trò" />
      }
      <vs-query-state [query]="roleQuery" [loading]="shape" loadingLabel="Đang tải vai trò…">
        <ng-template>
          @if (roleQuery.data()?.role; as role) {
            <vs-role-form [role]="role" />
          }
        </ng-template>
      </vs-query-state>
      <ng-template #shape>
        <div class="space-y-4">
          <vs-panel-placeholder layout="md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" />
          <vs-panel-placeholder [columns]="matrixColumns" [rows]="8" />
        </div>
      </ng-template>
    } @else {
      <vs-page-header title="Thêm vai trò" description="Nhóm các quyền để gán cho người dùng." />
      <vs-role-form />
    }
  `,
})
export class RoleEditorPage {
  /** The matrix: the group, an action each, and the group's other actions. */
  protected readonly matrixColumns = CRUD_ACTIONS.length + 2
  readonly roleId = input<string>()
  protected readonly roleQuery = injectQuery(() => {
    const roleId = this.roleId()
    return roleId ? { method: RoleService.method.getRole, input: { roleId } } : null
  })

  constructor() {
    showRecordName(() => {
      const role = this.roleQuery.data()?.role
      return role && roleNameLabel(role.name)
    })
  }
}
