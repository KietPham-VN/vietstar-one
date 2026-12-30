import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core'
import { LucideGlobe, LucideLogOut, LucideMonitorSmartphone } from '@lucide/angular'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { type Session, SessionKind, SessionService } from '@vietstar/api-client/identity/sessions'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { describeUserAgent } from '../../../core/format/user-agent'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { AuthFlow } from '../../../core/session/auth-flow'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { DateTime } from '../../../shared/ui/form-field'
import { injectNarrowerThan } from '../../../shared/ui/narrow'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'

function sessionKindLabel(kind: SessionKind) {
  return kind === SessionKind.BROWSER ? ('Trình duyệt' as const) : ('Không xác định' as const)
}

function deviceLabel(session: Session): string {
  const device = describeUserAgent(session.userAgent)
  return device ? [device.browser, device.os].filter(Boolean).join(' · ') : 'Không rõ'
}

@Component({
  selector: 'vs-sessions-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    LucideGlobe,
    LucideLogOut,
    LucideMonitorSmartphone,
    NzButtonModule,
    NzTableModule,
    NzTagModule,
    ConfirmDialog,
    DateTime,
    PageHeader,
    Panel,
    QueryState,
    EmptyState,
    TableScroll,
  ],
  template: `
    <vs-page-header title="Phiên đăng nhập" description="Các phiên đang hoạt động của tài khoản bạn." />
    <div class="space-y-4">
      <vs-panel title="Phiên đăng nhập" [description]="sessions.data() ? rows().length + ' phiên đang hoạt động' : undefined">
        <vs-query-state [query]="sessions" [skeleton]="{ columns: narrow() ? 1 : 6, rows: 3 }">
          <ng-template>
            @if (narrow()) {
              <ul class="divide-y divide-border" aria-label="Phiên đăng nhập">
                @for (session of rows(); track session.id) {
                  <li class="space-y-2 p-4">
                    <ng-container [ngTemplateOutlet]="deviceCell" [ngTemplateOutletContext]="{ $implicit: session }" />
                    <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-body-sm">
                      <dt class="text-muted">Bắt đầu</dt>
                      <dd><vs-date-time [value]="session.createdAt" /></dd>
                      <dt class="text-muted">Hoạt động gần nhất</dt>
                      <dd><vs-date-time [value]="session.lastSeenAt" /></dd>
                      <dt class="text-muted">Hết hạn nếu không hoạt động</dt>
                      <dd><vs-date-time [value]="session.idleExpiresAt" /></dd>
                      <dt class="text-muted">Tự đăng xuất muộn nhất</dt>
                      <dd><vs-date-time [value]="session.absoluteExpiresAt" /></dd>
                    </dl>
                    <button nz-button nzDanger type="button" (click)="revoking.open(session)">Thu hồi</button>
                  </li>
                } @empty {
                  <li><ng-container [ngTemplateOutlet]="empty" /></li>
                }
              </ul>
            } @else {
              <vs-table-scroll>
                <nz-table
                  #table
                  [nzData]="rows()"
                  [nzFrontPagination]="false"
                  [nzShowPagination]="false"
                  [nzNoResult]="empty"
                  nzSize="middle"
                >
                  <caption class="sr-only">
                    Phiên đăng nhập
                  </caption>
                  <thead>
                    <tr>
                      <th>Thiết bị</th>
                      <th>Bắt đầu</th>
                      <th>Hoạt động gần nhất</th>
                      <th>Hết hạn nếu không hoạt động</th>
                      <th>Tự đăng xuất muộn nhất</th>
                      <th class="text-right"><span class="sr-only">Thao tác</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (session of table.data; track session.id) {
                      <tr>
                        <td>
                          <ng-container [ngTemplateOutlet]="deviceCell" [ngTemplateOutletContext]="{ $implicit: session }" />
                        </td>
                        <td><vs-date-time [value]="session.createdAt" /></td>
                        <td><vs-date-time [value]="session.lastSeenAt" /></td>
                        <td><vs-date-time [value]="session.idleExpiresAt" /></td>
                        <td><vs-date-time [value]="session.absoluteExpiresAt" /></td>
                        <td class="text-right">
                          <button nz-button nzDanger nzSize="small" type="button" (click)="revoking.open(session)">Thu hồi</button>
                        </td>
                      </tr>
                    }
                  </tbody>
                </nz-table>
              </vs-table-scroll>
            }
            <ng-template #deviceCell let-session>
              <div class="flex items-center gap-3">
                <span class="flex size-8 shrink-0 items-center justify-center rounded-sm bg-surface-subtle text-muted">
                  <svg lucideGlobe class="size-4" [strokeWidth]="1.75" aria-hidden="true"></svg>
                </span>
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="text-label-lg text-foreground">{{ device(session) }}</span>
                    @if (session.current) {
                      <nz-tag nzColor="green">Phiên hiện tại</nz-tag>
                    }
                  </div>
                  <code class="font-mono text-body-sm text-muted">{{ kindLabel(session.kind) }}</code>
                  @if (session.userAgent) {
                    <details class="text-muted">
                      <summary class="min-h-11 w-fit cursor-pointer py-3 text-body-md text-primary hover:underline">
                        Chi tiết trình duyệt<span class="sr-only"> của {{ device(session) }}</span>
                      </summary>
                      <code class="block max-w-md font-mono text-mono-sm break-words">{{ session.userAgent }}</code>
                    </details>
                  }
                </div>
              </div>
            </ng-template>
            <ng-template #empty><vs-empty-state title="Không có phiên đăng nhập nào đang hoạt động." /></ng-template>
          </ng-template>
        </vs-query-state>
      </vs-panel>
      <section class="flex flex-wrap items-center justify-between gap-4 rounded-md border border-error bg-surface p-4">
        <div class="flex items-start gap-3">
          <svg lucideMonitorSmartphone class="mt-0.5 size-4 shrink-0 text-error" [strokeWidth]="1.75" aria-hidden="true"></svg>
          <div class="space-y-0.5">
            <h2 class="text-headline-sm text-foreground">Đăng xuất khỏi mọi thiết bị</h2>
            <p class="text-body-md text-muted">Thu hồi mọi phiên của tài khoản, kể cả phiên hiện tại trên trình duyệt này.</p>
          </div>
        </div>
        <button nz-button nzType="primary" nzDanger type="button" (click)="loggingOutAll.open(true)">
          <svg lucideLogOut class="size-4" aria-hidden="true"></svg>Đăng xuất khỏi mọi thiết bị
        </button>
      </section>
    </div>
    <vs-confirm-dialog
      [open]="revoking.isOpen()"
      title="Thu hồi phiên đăng nhập?"
      [description]="
        revoking.target()?.current
          ? 'Đây là phiên hiện tại. Bạn sẽ bị đăng xuất khỏi trình duyệt này.'
          : 'Thiết bị dùng phiên này sẽ bị đăng xuất ngay lập tức.'
      "
      confirmLabel="Thu hồi"
      [destructive]="true"
      [pending]="revoke.isPending()"
      [error]="revoke.error()"
      (confirm)="confirmRevoke()"
      (closed)="revoking.close(); revoke.reset()"
    />
    <vs-confirm-dialog
      [open]="loggingOutAll.isOpen()"
      title="Đăng xuất khỏi mọi thiết bị?"
      description="Tất cả phiên đăng nhập của bạn, kể cả phiên hiện tại, sẽ bị thu hồi."
      confirmLabel="Đăng xuất khỏi mọi thiết bị"
      [destructive]="true"
      [pending]="logoutAll.isPending()"
      [error]="logoutAll.error()"
      (confirm)="confirmLogoutAll()"
      (closed)="loggingOutAll.close(); logoutAll.reset()"
    />
  `,
})
export class SessionsPage {
  private readonly auth = inject(AuthFlow)
  private readonly notify = inject(NzMessageService)
  /** Sessions are cards where the table has no room for its button. */
  protected readonly narrow = injectNarrowerThan('md')
  protected readonly kindLabel = sessionKindLabel
  protected readonly device = deviceLabel
  protected readonly sessions = injectQuery(() => ({ method: SessionService.method.listSessions, input: {} }))
  protected readonly revoke = injectMutation(SessionService.method.revokeSession)
  protected readonly logoutAll = injectMutation(AuthService.method.logoutAll)
  protected readonly revoking = new ConfirmTarget<Session>()
  protected readonly loggingOutAll = new ConfirmTarget<true>()
  protected readonly rows = computed(() => this.sessions.data()?.sessions ?? [])

  protected async confirmRevoke(): Promise<void> {
    const session = this.revoking.target()
    if (!session) return
    try {
      await this.revoke.mutate({ sessionId: session.id })
    } catch {
      return
    }
    this.revoking.close()
    if (session.current) {
      // The application session is gone: end the BFF and identity-provider sessions too.
      this.auth.signOut()
      return
    }
    this.notify.success('Đã thu hồi phiên đăng nhập.')
    this.sessions.refetch()
  }

  /** LogoutAll revokes every application session, then the logout form ends this browser's BFF session. */
  protected async confirmLogoutAll(): Promise<void> {
    try {
      await this.logoutAll.mutate({})
    } catch {
      return
    }
    this.auth.signOut()
  }
}
