import { isPlatformBrowser } from '@angular/common'
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  PLATFORM_ID,
  signal,
  untracked,
} from '@angular/core'
import { type Client, Code, createClient } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { API_TRANSPORT } from '../../core/api/api-transport'
import { hasCode } from '../../core/errors'
import { optionalBoolean, optionalString } from '../../core/routing/search-params'
import { AuthFlow, signInUrl } from '../../core/session/auth-flow'
import { announceSessionEvent } from '../../core/session/session-broadcast'
import { SessionExpiredBanner } from '../../shared/ui/states'

/**
 * `/login?redirect=&expired=`: sign-in happens on Keycloak's pages behind the
 * BFF. This page leaves at once for `/api/auth/login`, which returns to the
 * (safe, existing) redirect target; after an expired session it says so first
 * and waits for the user. It never asks for a password.
 *
 * `/login?error=sign_in_failed` is where the server sends a refused callback:
 * the tab signs in once more for its own target (see pending-sign-in.ts), and
 * after a second refusal it stops and offers a link instead of looping.
 * `/login?error=provider_unavailable` means Keycloak could not be reached:
 * retrying at once would fail the same way, so the page explains and waits.
 */
const SIGNED_OUT_STATE = 'signed-out'
const SIGN_IN_FAILED = {
  title: 'Không thể hoàn tất đăng nhập',
  text: 'Yêu cầu đăng nhập đã hết hạn hoặc đã được dùng. Vui lòng đăng nhập lại.',
}
const PROVIDER_UNAVAILABLE = {
  title: 'Dịch vụ đăng nhập tạm thời gián đoạn',
  text: 'Không thể kết nối tới dịch vụ đăng nhập. Vui lòng thử lại sau ít phút.',
}
const ACCOUNT_UNAVAILABLE = {
  title: 'Tài khoản không thể đăng nhập',
  text: 'Tài khoản đã bị vô hiệu hóa hoặc chưa được cấp quyền truy cập. Vui lòng liên hệ quản trị viên.',
}

/**
 * Tells the other tabs about a finished sign-out, but only when this browser
 * really has no session: a forged link to the landing page changes nothing.
 */
async function announceSignOut(auth: Client<typeof AuthService>): Promise<void> {
  try {
    await auth.getCurrentUser({})
  } catch (error) {
    if (hasCode(error, Code.Unauthenticated)) announceSessionEvent('signed-out')
  }
}

@Component({
  selector: 'vs-login-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SessionExpiredBanner],
  host: { class: 'flex min-h-svh items-center justify-center bg-background p-6' },
  template: `
    <main id="main" class="w-full max-w-sm space-y-4">
      <div class="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          class="flex size-8 items-center justify-center rounded-sm bg-primary font-mono text-label-lg text-on-primary"
          >V</span
        >
        <span class="text-headline-sm text-foreground">Vietstar One</span>
      </div>
      @if (isExpired()) {
        <vs-session-expired-banner />
      }
      <h1 class="text-headline-md text-foreground">Đăng nhập</h1>
      @if (failure(); as message) {
        <div role="alert" class="rounded-sm border border-error/30 bg-error-container px-3 py-2.5 text-on-error-container">
          <p class="text-label-lg">{{ message.title }}</p>
          <p class="text-body-sm">{{ message.text }}</p>
        </div>
        <a [href]="target()" class="vs-button vs-button-primary">Đăng nhập lại</a>
      } @else if (waiting()) {
        <button type="button" class="vs-button vs-button-primary" (click)="waiting.set(false)">Đăng nhập lại</button>
      } @else {
        <p class="text-body-md text-muted" role="status" aria-live="polite">
          <span class="vs-spinner mr-2 align-[-2px]" aria-hidden="true"></span>Đang chuyển đến trang đăng nhập…
        </p>
        <p class="text-body-sm text-muted">
          Nếu trình duyệt không tự chuyển, hãy
          <a [href]="target()" class="text-primary underline underline-offset-2">mở trang đăng nhập</a>.
        </p>
      }
    </main>
  `,
})
export class LoginPage {
  readonly redirect = input<string>()
  readonly expired = input<string>()
  readonly error = input<string>()
  /** `signed-out` on the page a sign-out lands on, once Keycloak ended its session (see the server's logout). */
  readonly state = input<string>()
  protected readonly isExpired = computed(() => optionalBoolean(this.expired()) === true)
  /** The session expired and the user has not asked to sign in again yet. */
  protected readonly waiting = linkedSignal(this.isExpired)
  protected readonly target = computed(() => signInUrl(optionalString(this.redirect())))
  protected readonly failure = signal<{ title: string; text: string } | undefined>(undefined)

  private readonly auth = inject(AuthFlow)

  constructor() {
    // The wait ends with the button, or with a navigation to this page without the notice (Back to a staff page).
    let waited = false
    effect(() => {
      const waiting = this.waiting()
      if (waited && !waiting)
        untracked(() => {
          this.signIn()
        })
      waited = waiting
    })
    const me = createClient(AuthService, inject(API_TRANSPORT))
    if (isPlatformBrowser(inject(PLATFORM_ID))) {
      // Inputs are bound before the first change detection; read them then.
      queueMicrotask(() => {
        const error = optionalString(this.error())
        if (error === 'account_unavailable') this.failure.set(ACCOUNT_UNAVAILABLE)
        else if (error === 'provider_unavailable') this.failure.set(PROVIDER_UNAVAILABLE)
        else if (error !== undefined) {
          if (!this.auth.retrySignIn()) this.failure.set(SIGN_IN_FAILED)
        } else if (optionalString(this.state()) === SIGNED_OUT_STATE) {
          void announceSignOut(me).then(() => {
            this.auth.signIn(undefined)
          })
        } else if (!this.waiting()) this.signIn()
      })
    }
  }

  private signIn(): void {
    this.auth.signIn(optionalString(this.redirect()))
  }
}
