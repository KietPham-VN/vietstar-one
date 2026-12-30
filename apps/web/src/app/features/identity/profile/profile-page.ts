import { afterNextRender, ChangeDetectionStrategy, Component, computed, DOCUMENT, inject, Injector, signal } from '@angular/core'
import { LucideKeyRound, LucidePencil } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { userStatusColor, userStatusLabel } from '../../../core/identity/labels'
import { AuthFlow } from '../../../core/session/auth-flow'
import { CurrentUser } from '../../../core/session/current-user'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { EffectivePermissionsTable } from '../shared/access'
import { AccessLookups } from '../shared/access-lookups'
import { initials } from '../../../core/format/format'
import { ProfileNameForm } from './profile-name-form'

/**
 * The signed-in user's account. Users rename themselves here ("Sửa tên hiển
 * thị"); the email address is changed by an administrator. Passwords live in
 * Keycloak: "Đổi mật khẩu" goes to the identity provider's own page through the
 * BFF and comes back here.
 */
@Component({
  selector: 'vs-profile-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [AccessLookups],
  imports: [
    LucideKeyRound,
    LucidePencil,
    NzButtonModule,
    ProfileNameForm,
    NzTagModule,
    DateTime,
    PageHeader,
    Panel,
    EffectivePermissionsTable,
  ],
  template: `
    <vs-page-header title="Hồ sơ của tôi" />
    @if (current.user(); as user) {
      <div class="grid gap-4 lg:grid-cols-2">
        <vs-panel title="Thông tin tài khoản">
          @if (!editing()) {
            <!-- -my-1.5 centres the 32 px button on the 20 px panel title. -->
            <button vsActions id="profile-edit-name" class="-my-1.5" nz-button nzSize="small" type="button" (click)="edit()">
              <svg lucidePencil class="size-4" aria-hidden="true"></svg>Sửa tên hiển thị
            </button>
          }
          <div class="space-y-5 p-4">
            @if (editing()) {
              <vs-profile-name-form [user]="user" (closed)="close()" />
            } @else {
              <div class="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  class="inline-flex size-10 items-center justify-center rounded-md bg-primary text-label-lg text-on-primary"
                  >{{ initials() }}</span
                >
                <div class="min-w-0">
                  <p class="text-headline-sm break-words text-foreground">{{ name() }}</p>
                  <p class="text-body-md break-words text-muted">{{ user.email }}</p>
                </div>
              </div>
            }
            <dl class="grid gap-3 lg:grid-cols-2">
              <div>
                <dt class="text-label-md text-muted">Tên đăng nhập</dt>
                <dd><code class="font-mono text-mono-sm">{{ user.username }}</code></dd>
              </div>
              <div>
                <dt class="text-label-md text-muted">Email</dt>
                <dd>
                  <code class="font-mono text-mono-sm break-all">{{ user.email }}</code>
                  <p class="text-body-sm text-muted">Liên hệ quản trị viên để đổi email.</p>
                </dd>
              </div>
              <div>
                <dt class="text-label-md text-muted">Trạng thái</dt>
                <dd><nz-tag [nzColor]="statusColor(user.status)">{{ statusLabel(user.status) }}</nz-tag></dd>
              </div>
              <div>
                <dt class="text-label-md text-muted">Ngày tạo</dt>
                <dd><vs-date-time [value]="user.createdAt" /></dd>
              </div>
            </dl>
          </div>
        </vs-panel>
        <vs-panel title="Đổi mật khẩu" description="Sau khi đổi mật khẩu, các phiên đăng nhập khác có thể bị đăng xuất.">
          <div class="space-y-4 p-4">
            <p class="text-body-md text-muted">
              Mật khẩu được quản lý bởi hệ thống đăng nhập tập trung. Bạn sẽ được chuyển đến trang đổi mật khẩu và quay lại đây sau khi hoàn
              tất.
            </p>
            <div class="flex justify-end">
              <button nz-button nzType="primary" type="button" (click)="auth.changePassword()">
                <svg lucideKeyRound class="size-4" aria-hidden="true"></svg>Đổi mật khẩu
              </button>
            </div>
          </div>
        </vs-panel>
        <vs-panel
          class="lg:col-span-2"
          title="Quyền hiệu lực"
          description="Tổng hợp quyền từ các vai trò và quyền cấp trực tiếp còn hiệu lực."
        >
          <vs-effective-permissions-table [permissions]="current.permissions()" emptyText="Người dùng chưa có quyền nào." />
        </vs-panel>
      </div>
    }
  `,
})
export class ProfilePage {
  protected readonly current = inject(CurrentUser)
  protected readonly auth = inject(AuthFlow)
  protected readonly statusLabel = userStatusLabel
  protected readonly statusColor = userStatusColor
  protected readonly name = computed(() => {
    const user = this.current.user()
    return user ? user.displayName || user.username : ''
  })
  protected readonly initials = computed(() => initials(this.name()))
  protected readonly editing = signal(false)
  private readonly document = inject(DOCUMENT)
  private readonly injector = inject(Injector)

  protected edit(): void {
    this.editing.set(true)
    this.focusAfterRender('profile-display-name')
  }

  /** Leaves the form and gives the focus back to the button that opened it. */
  protected close(): void {
    this.editing.set(false)
    this.focusAfterRender('profile-edit-name')
  }

  private focusAfterRender(id: string): void {
    afterNextRender(() => this.document.getElementById(id)?.focus(), { injector: this.injector })
  }
}
