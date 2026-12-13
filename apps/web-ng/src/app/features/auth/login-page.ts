import { ChangeDetectionStrategy, Component, computed, inject, input, PLATFORM_ID } from '@angular/core'
import { isPlatformBrowser } from '@angular/common'
import { optionalBoolean, optionalString } from '../../core/routing/search-params'
import { AuthFlow, signInUrl } from '../../core/session/auth-flow'
import { SessionExpiredBanner } from '../../shared/ui/states'

/**
 * `/login?redirect=&expired=`: sign-in happens on Keycloak's pages behind the
 * BFF. This page only explains an expired session and leaves at once for
 * `/api/auth/login`, which returns to the (safe, existing) redirect target.
 * It never asks for a password.
 */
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
      @if (expired()) {
        <vs-session-expired-banner />
      }
      <h1 class="text-headline-md text-foreground">Đăng nhập</h1>
      <p class="text-body-md text-muted" role="status" aria-live="polite">
        <span class="vs-spinner mr-2 align-[-2px]" aria-hidden="true"></span>Đang chuyển đến trang đăng nhập…
      </p>
      <p class="text-body-sm text-muted">
        Nếu trình duyệt không tự chuyển, hãy
        <a [href]="target()" class="text-primary underline underline-offset-2">mở trang đăng nhập</a>.
      </p>
    </main>
  `,
})
export class LoginPage {
  readonly redirect = input<string>()
  readonly expiredParam = input<string>(undefined, { alias: 'expired' })
  protected readonly expired = computed(() => optionalBoolean(this.expiredParam()) === true)
  protected readonly target = computed(() => signInUrl(optionalString(this.redirect())))

  constructor() {
    const auth = inject(AuthFlow)
    if (isPlatformBrowser(inject(PLATFORM_ID))) {
      // Inputs are bound before the first change detection; read them then.
      queueMicrotask(() => auth.signIn(optionalString(this.redirect())))
    }
  }
}
