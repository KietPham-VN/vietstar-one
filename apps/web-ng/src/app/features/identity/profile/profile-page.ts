import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core'
import { LucideKeyRound } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { userStatusColor, userStatusLabel } from '../../../core/identity/labels'
import { AuthFlow } from '../../../core/session/auth-flow'
import { CurrentUser } from '../../../core/session/current-user'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { EffectivePermissionsTable } from '../shared/access'

/**
 * The signed-in user's account. Passwords live in Keycloak: "Đổi mật khẩu"
 * goes to the identity provider's own page through the BFF and comes back here.
 */
@Component({
  selector: 'vs-profile-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideKeyRound, NzButtonModule, NzTagModule, DateTime, PageHeader, Panel, EffectivePermissionsTable],
  template: `
    <vs-page-header title="Hồ sơ của tôi" />
    @if (current.user(); as user) {
      <div class="grid gap-4 lg:grid-cols-2">
        <vs-panel title="Thông tin tài khoản">
          <div class="space-y-5 p-4">
            <div class="flex items-center gap-3">
              <span
                aria-hidden="true"
                class="inline-flex size-10 items-center justify-center rounded-md bg-primary text-label-lg text-on-primary"
                >{{ initials() }}</span
              >
              <div class="min-w-0">
                <p class="truncate text-headline-sm text-foreground">{{ name() }}</p>
                <p class="truncate text-body-md text-muted">{{ user.email }}</p>
              </div>
            </div>
            <dl class="grid gap-3 lg:grid-cols-2">
              <div>
                <dt class="text-label-md text-muted">Tên đăng nhập</dt>
                <dd><code class="font-mono text-mono-sm">{{ user.username }}</code></dd>
              </div>
              <div>
                <dt class="text-label-md text-muted">Email</dt>
                <dd><code class="font-mono text-mono-sm">{{ user.email }}</code></dd>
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
  protected readonly initials = computed(
    () =>
      this.name()
        .split(/\s+/)
        .filter(Boolean)
        .slice(-2)
        .map((part) => part[0]?.toUpperCase())
        .join('') || '?',
  )
}
