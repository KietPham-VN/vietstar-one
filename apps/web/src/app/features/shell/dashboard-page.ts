import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucideChevronRight, LucideDynamicIcon, LucideRefreshCw } from '@lucide/angular'
import { SystemService } from '@vietstar/api-client/system'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { initials } from '../../core/format/format'
import { userStatusColor, userStatusLabel } from '../../core/identity/labels'
import { holdsSomewhere, type PermissionCode } from '../../core/identity/permissions'
import { injectQuery } from '../../core/query/query'
import { CurrentUser } from '../../core/session/current-user'
import { Hint } from '../../shared/ui/hint'
import { PageHeader, Panel } from '../../shared/ui/page-header'
import { DASHBOARD_LINKS, visible } from './navigation'

/** Landing page: the signed-in account, real server status and links the user may open. No synthetic metrics. */
@Component({
  selector: 'vs-dashboard-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideChevronRight, LucideDynamicIcon, LucideRefreshCw, NzButtonModule, NzTagModule, Hint, PageHeader, Panel],
  template: `
    <vs-page-header title="Tổng quan" [description]="'Xin chào, ' + name()" />
    <div class="grid gap-4 lg:grid-cols-[1fr_360px]">
      <vs-panel title="Truy cập nhanh">
        <ul class="divide-y divide-border">
          @for (link of links(); track link.to) {
            <li>
              <a
                [routerLink]="link.to"
                class="flex items-center gap-3 px-4 py-3 transition-colors duration-100 ease-out hover:bg-surface-subtle focus-visible:-outline-offset-2"
              >
                <span class="flex size-8 shrink-0 items-center justify-center rounded-sm bg-surface-subtle text-muted">
                  <svg [lucideIcon]="link.icon" class="size-4" [strokeWidth]="1.75"></svg>
                </span>
                <span class="min-w-0 flex-1">
                  <span class="block text-label-lg text-foreground">{{ link.label }}</span>
                  <span class="block text-body-sm text-muted">{{ link.hint }}</span>
                </span>
                <svg lucideChevronRight class="size-4 text-faint"></svg>
              </a>
            </li>
          }
        </ul>
      </vs-panel>
      <div class="space-y-4">
        <vs-panel title="Tài khoản của bạn">
          @if (user(); as u) {
            <div class="space-y-3 px-4 py-4">
              <div class="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  class="inline-flex size-10 shrink-0 items-center justify-center rounded-sm bg-primary text-label-md text-on-primary"
                  >{{ initials() }}</span
                >
                <div class="min-w-0">
                  <p class="text-label-lg break-words text-foreground">{{ name() }}</p>
                  <code class="font-mono text-mono-sm text-muted">{{ u.username }}</code>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <nz-tag [nzColor]="statusColor(u.status)">{{ statusLabel(u.status) }}</nz-tag>
                <nz-tag nzColor="processing" class="tabular-nums">{{ permissionCount() }} quyền hiệu lực</nz-tag>
              </div>
            </div>
          }
        </vs-panel>
        <vs-panel title="Trạng thái hệ thống">
          <button
            vsActions
            nz-button
            nzType="text"
            nzSize="small"
            type="button"
            class="inline-flex items-center px-2"
            aria-label="Kiểm tra kết nối"
            vsHint
            [disabled]="ping.isFetching()"
            (click)="ping.refetch()"
          >
            <svg lucideRefreshCw class="size-4" aria-hidden="true" [class.animate-spin]="ping.isFetching()"></svg>
          </button>
          <div class="px-4 py-4">
            <p role="status" class="flex items-center gap-2 text-body-md text-foreground">
              @if (ping.isPending()) {
                <nz-tag>Đang kiểm tra kết nối…</nz-tag>
              } @else if (ping.isError()) {
                <nz-tag nzColor="error">Mất kết nối. Kiểm tra mạng rồi thử lại.</nz-tag>
              } @else if (ping.data(); as data) {
                <nz-tag nzColor="success">Đã kết nối · phiên bản {{ data.version }}</nz-tag>
              }
            </p>
          </div>
        </vs-panel>
      </div>
    </div>
  `,
})
export class DashboardPage {
  private readonly currentUser = inject(CurrentUser)
  protected readonly user = this.currentUser.user
  protected readonly name = computed(() => this.user()?.displayName || this.user()?.username || '')
  protected readonly initials = computed(() => initials(this.name()))
  protected readonly permissionCount = computed(() => this.currentUser.permissions().length)
  protected readonly links = computed(() => {
    const permissions = this.currentUser.permissions()
    return visible(DASHBOARD_LINKS, (code: PermissionCode) => holdsSomewhere(permissions, code))
  })
  protected readonly ping = injectQuery(() => ({ method: SystemService.method.ping, input: {} }))
  protected readonly statusLabel = userStatusLabel
  protected readonly statusColor = userStatusColor
}
