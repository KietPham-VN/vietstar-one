// The public website renders these states too: keep NG-ZORRO out of this file
// (scripts/check-bundle.ts fails the build check otherwise).
import { NgTemplateOutlet } from '@angular/common'
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  InjectionToken,
  input,
  output,
  type Signal,
  type TemplateRef,
} from '@angular/core'
import { RouterLink } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { LucideClock, LucideInbox, LucideRefreshCw, LucideShieldX, LucideTriangleExclamationPoint } from '@lucide/angular'
import { errorMessage, hasCode } from '../../core/errors'

/** Spinner plus label, announced politely. */
@Component({
  selector: 'vs-loading-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'status', 'aria-live': 'polite', class: 'flex items-center justify-center gap-2 py-12 text-body-md text-muted' },
  template: `<span class="vs-spinner" aria-hidden="true"></span><span>{{ label() }}</span>`,
})
export class LoadingState {
  readonly label = input('Đang tải…')
}

/** Table-shaped placeholders while a list loads. */
@Component({
  selector: 'vs-table-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'status', 'aria-live': 'polite', class: 'block' },
  template: `
    <span class="sr-only">{{ label() }}</span>
    <div aria-hidden="true">
      @if (header()) {
        <div class="flex h-table-header items-center gap-4 border-b border-border bg-surface-subtle px-4">
          @for (column of columnList(); track $index) {
            <div class="vs-skeleton h-3 flex-1"></div>
          }
        </div>
      }
      @for (row of rowList(); track $index) {
        <div class="flex h-table-row items-center gap-4 border-b border-border px-4 last:border-b-0">
          @for (column of columnList(); track $index) {
            <div class="vs-skeleton h-3 flex-1"></div>
          }
        </div>
      }
    </div>
  `,
})
export class TableSkeleton {
  readonly label = input('Đang tải…')
  readonly columns = input(4)
  readonly rows = input(5)
  /** False inside a table that has its own headers already. */
  readonly header = input(true)
  protected readonly columnList = computed(() => Array.from({ length: this.columns() }))
  protected readonly rowList = computed(() => Array.from({ length: this.rows() }))
}

/**
 * Given by a list that keeps its frame while the rows of new criteria load (`vs-query-state`): what stands in their
 * place, so that a list still waiting never says that nothing was found.
 */
export const AWAITED_ROWS = new InjectionToken<Signal<TemplateRef<unknown> | undefined>>('rows still loading')

/** Nothing to show yet; project an action (e.g. a create button). */
@Component({
  selector: 'vs-empty-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideInbox, NgTemplateOutlet],
  host: {
    '[attr.title]': 'null',
    '[class]': "awaited?.() ? 'block' : 'flex flex-col items-center justify-center gap-3 px-6 py-12 text-center'",
  },
  template: `
    @if (awaited?.(); as rows) {
      <ng-container [ngTemplateOutlet]="rows" />
    } @else {
      <span class="flex size-10 items-center justify-center rounded-md bg-surface-subtle text-muted"
        ><svg lucideInbox class="size-5"></svg
      ></span>
      <div class="max-w-md space-y-1">
        <p class="text-headline-sm text-foreground">{{ title() }}</p>
        @if (description()) {
          <p class="text-body-md text-muted">{{ description() }}</p>
        }
      </div>
      <ng-content />
    }
  `,
})
export class EmptyState {
  readonly title = input.required<string>()
  readonly description = input<string>()
  protected readonly awaited = inject(AWAITED_ROWS, { optional: true })
}

/** 403: the signed-in user lacks the permission. `compact` hides the way back when shown inside a panel. */
@Component({
  selector: 'vs-permission-denied-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideShieldX, RouterLink],
  host: { 'data-testid': 'permission-denied', class: 'flex flex-col items-center justify-center gap-3 px-6 py-12 text-center' },
  template: `
    <span class="flex size-10 items-center justify-center rounded-md bg-error-container text-on-error-container"
      ><svg lucideShieldX class="size-5"></svg
    ></span>
    <div class="max-w-md space-y-1">
      <p class="text-headline-sm text-foreground">Không có quyền truy cập</p>
      <p class="text-body-md text-muted">
        Tài khoản của bạn không được cấp quyền xem nội dung này. Hãy liên hệ quản trị viên nếu bạn cần quyền truy cập.
      </p>
      @if (needed()) {
        <p class="text-body-md text-muted" data-testid="permission-needed">Quyền cần có: {{ needed() }}.</p>
      }
    </div>
    @if (!compact()) {
      <a class="vs-button vs-button-sm vs-button-secondary" routerLink="/dashboard">Về trang tổng quan</a>
    }
  `,
})
export class PermissionDeniedState {
  readonly compact = input(false)
  /** The missing permission in words ("Xem thực đơn"), never its code; nothing is said without it. */
  readonly needed = input<string>()
}

/** A failed load with a retry; PermissionDenied gets its own state. */
@Component({
  selector: 'vs-error-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideTriangleExclamationPoint, LucideRefreshCw, PermissionDeniedState],
  host: { '[attr.title]': 'null' },
  template: `
    @if (denied()) {
      <vs-permission-denied-state [compact]="compact()" />
    } @else {
      <div role="alert" class="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
        <span class="flex size-10 items-center justify-center rounded-md bg-error-container text-on-error-container">
          <svg lucideTriangleExclamationPoint class="size-5"></svg>
        </span>
        <div class="max-w-md space-y-1">
          <p class="text-headline-sm text-foreground">{{ title() }}</p>
          <p class="text-body-md text-muted">{{ description() }}</p>
        </div>
        @if (retryable()) {
          <button class="vs-button vs-button-sm vs-button-secondary" type="button" (click)="retry.emit()">
            <svg lucideRefreshCw class="size-4"></svg>
            {{ retryLabel() }}
          </button>
        }
      </div>
    }
  `,
})
export class ErrorState {
  readonly error = input.required<unknown>()
  readonly compact = input(false)
  readonly retryable = input(true)
  readonly title = input('Không thể tải dữ liệu')
  readonly retryLabel = input('Thử lại')
  /** Shown instead of the message chosen by the error code. */
  readonly message = input<string>()
  readonly retry = output()
  protected readonly denied = computed(() => hasCode(this.error(), Code.PermissionDenied))
  protected readonly description = computed(() => this.message() ?? errorMessage(this.error()))
}

/**
 * For whoever shows a `vs-outdated-notice`: it goes once the data is there, and a focus on its button moves to `target`
 * instead of being lost to the document. Call in the constructor of the component whose template holds the notice.
 */
export function keepFocusOf(
  notice: Signal<ElementRef<HTMLElement> | undefined>,
  outdated: () => boolean,
  target: () => HTMLElement | null,
) {
  effect(() => {
    const element = notice()?.nativeElement
    if (outdated() || !element?.contains(element.ownerDocument.activeElement)) return
    const next = target()
    if (!next) return
    if (next.tabIndex < 0) next.tabIndex = -1
    next.focus({ preventScroll: true })
  })
}

/** Data kept on screen after it could not be loaded again: says that it is old, and loads it again. */
@Component({
  selector: 'vs-outdated-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'alert',
    class:
      'flex flex-wrap items-center gap-3 rounded-sm border border-warning/30 bg-warning-container px-3 py-2.5 text-on-warning-container',
  },
  template: `
    <p class="m-0 min-w-0 flex-1 text-body-md">{{ text() }}</p>
    <button class="vs-button vs-button-sm vs-button-secondary" type="button" (click)="retry.emit()">Thử lại</button>
  `,
})
export class OutdatedNotice {
  readonly text = input('Chưa cập nhật được. Dữ liệu đang hiện là của lần tải trước và có thể đã cũ.')
  readonly retry = output()
}

/** 401 recovery banner on the sign-in page after a session ended. */
@Component({
  selector: 'vs-session-expired-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideClock],
  host: {
    role: 'alert',
    'data-testid': 'session-expired',
    class:
      'flex flex-wrap items-center gap-3 rounded-sm border border-warning/30 bg-warning-container px-3 py-2.5 text-on-warning-container',
  },
  template: `
    <svg lucideClock class="size-4 shrink-0"></svg>
    <div class="min-w-0 flex-1">
      <p class="text-label-lg">Phiên làm việc đã hết hạn</p>
      <p class="text-body-sm">Vui lòng đăng nhập lại để tiếp tục. Thay đổi chưa lưu trên trang trước có thể đã bị mất.</p>
    </div>
  `,
})
export class SessionExpiredBanner {}
