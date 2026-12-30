import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { Router } from '@angular/router'
import { LucideKeyRound, LucideLogOut, LucideShieldCheck, LucideUserRound, LucideUserX } from '@lucide/angular'
import { type User, UserStatus } from '@vietstar/api-client/identity'
import { SessionService } from '@vietstar/api-client/identity/sessions'
import { UserService } from '@vietstar/api-client/identity/users'
import { NzAlertModule } from 'ng-zorro-antd/alert'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTabsModule } from 'ng-zorro-antd/tabs'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { userStatusColor, userStatusLabel } from '../../../core/identity/labels'
import { P } from '../../../core/identity/permissions'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { showRecordName } from '../../../core/routing/record-name'
import { optionalBoolean, optionalEnum } from '../../../core/routing/search-params'
import { BackLink } from '../../../shared/ui/back-link'
import { Can } from '../../../shared/ui/can'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { PageHeader } from '../../../shared/ui/page-header'
import { PanelPlaceholder, TabsPlaceholder } from '../../../shared/ui/panel-placeholder'
import { QueryState } from '../../../shared/ui/query-state'
import { injectRefreshAccess } from '../shared/access'
import { AccessLookups } from '../shared/access-lookups'
import { UserAccess } from './user-access'
import { UserEffective } from './user-effective'
import { UserProfile } from './user-profile'
import { initials } from '../../../core/format/format'

export const USER_DETAIL_TABS = ['profile', 'access', 'effective'] as const

@Component({
  selector: 'vs-user-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideLogOut, LucideUserRound, LucideUserX, NzButtonModule, NzTagModule, Can, ConfirmDialog, PageHeader],
  template: `
    <vs-page-header [title]="name()" [description]="user().email">
      <span
        vsLeading
        aria-hidden="true"
        class="inline-flex size-11 shrink-0 items-center justify-center rounded-md bg-primary text-label-lg text-on-primary"
        >{{ initials() }}</span
      >
      <ng-container vsMeta>
        <nz-tag class="font-mono">{{ user().username }}</nz-tag>
        <nz-tag [nzColor]="statusColor(user().status)">{{ statusLabel(user().status) }}</nz-tag>
      </ng-container>
      <ng-container vsActions>
        <button *vsCan="P.sessionsRevoke" nz-button type="button" (click)="confirm.open('sessions')">
          <svg lucideLogOut class="size-4" aria-hidden="true"></svg>Đăng xuất mọi phiên của người dùng
        </button>
        <button *vsCan="P.usersDisable" nz-button type="button" [nzDanger]="!isDisabled()" (click)="confirm.open('status')">
          @if (isDisabled()) {
            <svg lucideUserRound class="size-4" aria-hidden="true"></svg>Kích hoạt lại
          } @else {
            <svg lucideUserX class="size-4" aria-hidden="true"></svg>Vô hiệu hóa
          }
        </button>
      </ng-container>
    </vs-page-header>
    <vs-confirm-dialog
      [open]="confirm.target() === 'status'"
      [title]="isDisabled() ? 'Kích hoạt lại tài khoản?' : 'Vô hiệu hóa tài khoản?'"
      [description]="
        isDisabled()
          ? 'Tài khoản ' + user().username + ' sẽ có thể đăng nhập trở lại.'
          : 'Tài khoản ' + user().username + ' sẽ không thể đăng nhập cho đến khi được kích hoạt lại.'
      "
      [confirmLabel]="isDisabled() ? 'Kích hoạt lại' : 'Vô hiệu hóa'"
      [destructive]="!isDisabled()"
      [pending]="statusMutation().isPending()"
      [error]="statusMutation().error()"
      (confirm)="confirmStatus()"
      (closed)="confirm.close(); statusMutation().reset()"
    />
    <vs-confirm-dialog
      [open]="confirm.target() === 'sessions'"
      title="Thu hồi mọi phiên đăng nhập?"
      [description]="'Tất cả thiết bị của ' + user().username + ' sẽ bị đăng xuất ngay lập tức.'"
      confirmLabel="Thu hồi"
      [destructive]="true"
      [pending]="revokeSessions.isPending()"
      [error]="revokeSessions.error()"
      (confirm)="confirmRevokeSessions()"
      (closed)="confirm.close(); revokeSessions.reset()"
    />
  `,
})
export class UserHeader {
  readonly user = input.required<User>()
  private readonly notify = inject(NzMessageService)
  private readonly refresh = injectRefreshAccess()
  protected readonly P = P
  protected readonly confirm = new ConfirmTarget<'status' | 'sessions'>()
  protected readonly statusLabel = userStatusLabel
  protected readonly statusColor = userStatusColor
  private readonly disable = injectMutation(UserService.method.disableUser)
  private readonly enable = injectMutation(UserService.method.enableUser)
  protected readonly revokeSessions = injectMutation(SessionService.method.revokeUserSessions)
  protected readonly isDisabled = computed(() => this.user().status === UserStatus.DISABLED)
  protected readonly statusMutation = computed(() => (this.isDisabled() ? this.enable : this.disable))
  protected readonly name = computed(() => this.user().displayName || this.user().username)
  protected readonly initials = computed(() => initials(this.name()))

  protected async confirmStatus(): Promise<void> {
    try {
      await this.statusMutation().mutate({ userId: this.user().id, expectedVersion: this.user().version })
    } catch {
      return
    }
    this.confirm.close()
    this.refresh()
  }

  protected async confirmRevokeSessions(): Promise<void> {
    let count: bigint
    try {
      count = (await this.revokeSessions.mutate({ userId: this.user().id })).revokedSessions
    } catch {
      return
    }
    this.confirm.close()
    this.notify.success(`Đã thu hồi ${Number(count)} phiên đăng nhập.`)
  }
}

@Component({
  selector: 'vs-user-detail-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // One branch list and one permission catalog for the tabs of this page.
  providers: [AccessLookups],
  imports: [
    LucideKeyRound,
    LucideShieldCheck,
    LucideUserRound,
    NzAlertModule,
    NzTabsModule,
    BackLink,
    PageHeader,
    PanelPlaceholder,
    QueryState,
    TabsPlaceholder,
    UserHeader,
    UserProfile,
    UserAccess,
    UserEffective,
  ],
  template: `
    <vs-back-link to="/admin/users" label="Người dùng" />
    @if (user(); as user) {
      <vs-user-header [user]="user" />
    } @else {
      <vs-page-header title="Chi tiết người dùng" />
    }
    <vs-query-state [query]="userQuery" [loading]="shape" loadingLabel="Đang tải người dùng…">
      <ng-template>
        @if (user(); as user) {
          @if (isCreated()) {
            <nz-alert
              class="mb-4 block"
              nzType="success"
              nzShowIcon
              [nzMessage]="'Đã tạo người dùng ' + user.username + ' và gửi email kích hoạt.'"
            />
          }
          <nz-tabs [nzSelectedIndex]="tabIndex()" (nzSelectedIndexChange)="selectTab($event)">
            <!-- Rendered eagerly and kept, so unsaved profile edits survive switching tabs. -->
            <nz-tab [nzTitle]="profileTitle">
              <vs-user-profile [user]="user" />
            </nz-tab>
            <nz-tab [nzTitle]="accessTitle">
              <ng-template nz-tab><vs-user-access [userId]="user.id" /></ng-template>
            </nz-tab>
            <nz-tab [nzTitle]="effectiveTitle">
              <ng-template nz-tab><vs-user-effective [userId]="user.id" /></ng-template>
            </nz-tab>
          </nz-tabs>
          <ng-template #profileTitle><svg lucideUserRound class="mr-1.5 inline size-4" aria-hidden="true"></svg>Hồ sơ</ng-template>
          <ng-template #accessTitle
            ><svg lucideKeyRound class="mr-1.5 inline size-4" aria-hidden="true"></svg>Vai trò &amp; quyền trực tiếp</ng-template
          >
          <ng-template #effectiveTitle
            ><svg lucideShieldCheck class="mr-1.5 inline size-4" aria-hidden="true"></svg>Kiểm tra quyền hiệu lực (PBAC)</ng-template
          >
        }
      </ng-template>
    </vs-query-state>
    <ng-template #shape>
      <vs-tabs-placeholder>
        <div class="grid gap-4 lg:grid-cols-[1fr_380px]">
          <vs-panel-placeholder layout="sm:grid-cols-2" />
          <vs-panel-placeholder [fields]="3" />
        </div>
      </vs-tabs-placeholder>
    </ng-template>
  `,
})
export class UserDetailPage {
  private readonly router = inject(Router)
  readonly userId = input.required<string>()
  readonly created = input<string>()
  readonly tab = input<string>()
  protected readonly isCreated = computed(() => optionalBoolean(this.created()) === true)
  protected readonly tabIndex = computed(() =>
    Math.max(0, USER_DETAIL_TABS.indexOf(optionalEnum(USER_DETAIL_TABS, this.tab()) ?? 'profile')),
  )
  protected readonly userQuery = injectQuery(() => ({ method: UserService.method.getUser, input: { userId: this.userId() } }))
  protected readonly user = computed(() => this.userQuery.data()?.user)

  constructor() {
    showRecordName(() => this.user()?.displayName || this.user()?.username)
  }

  protected selectTab(index: number): void {
    if (index === this.tabIndex()) return
    const tab = USER_DETAIL_TABS[index]
    void this.router.navigate(['/admin/users', this.userId()], {
      queryParams: { tab: tab === 'profile' ? null : tab },
      queryParamsHandling: 'merge',
      replaceUrl: true,
    })
  }
}
