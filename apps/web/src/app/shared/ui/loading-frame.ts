import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, inject, input, output, signal } from '@angular/core'
import { LucideRefreshCw } from '@lucide/angular'

/** A shorter wait is not mentioned; `vs-loading-frame` in styles/app.css shows the placeholder bars after the same time. */
export const ANNOUNCED_AFTER_MS = 300
/** After this the wait is no longer an ordinary one: the frame says so and offers to ask again. */
const LONG_WAIT_MS = 8_000

/**
 * What surrounds the placeholders of a page while its data loads. The page projects their shape (its own grid, headings
 * and `vs-skeleton` bars at the size of the content); this frame hides it from assistive technology and the keyboard,
 * announces the wait, shows the bars only when the answer is not there at once (their space is reserved from the
 * start), and offers a way on when the wait is long, over the placeholders, so nothing moves.
 */
@Component({
  selector: 'vs-loading-frame',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideRefreshCw],
  host: { class: 'vs-loading-frame relative block' },
  template: `
    <p role="status" class="sr-only">{{ status() }}</p>
    <div aria-hidden="true" inert><ng-content /></div>
    @if (long()) {
      <div class="absolute inset-x-0 top-12 flex justify-center px-4">
        <div class="flex flex-wrap items-center gap-3 rounded-md border border-border-strong bg-surface px-4 py-3 shadow-overlay">
          <p class="text-body-md text-foreground" aria-hidden="true">{{ status() }}</p>
          <button class="vs-button vs-button-sm vs-button-secondary" type="button" (click)="askAgain()">
            <svg lucideRefreshCw class="size-4" aria-hidden="true"></svg>Tải lại
          </button>
        </div>
      </div>
    }
  `,
})
export class LoadingFrame {
  /** What is loading, in words: "Đang tải tồn kho…". */
  readonly label = input('Đang tải…')
  /** Ask again for what is loading; reads only, so asking twice is safe. */
  readonly retry = output()

  protected readonly status = signal('')
  protected readonly long = signal(false)
  private timers: ReturnType<typeof setTimeout>[] = []

  constructor() {
    // In the browser only: a timer would hold back a page rendered on the server.
    afterNextRender(() => {
      this.wait(ANNOUNCED_AFTER_MS)
    })
    inject(DestroyRef).onDestroy(() => {
      this.stop()
    })
  }

  /** The button stays, with the focus on it, until the answer replaces the frame. */
  protected askAgain(): void {
    this.wait(0)
    this.retry.emit()
  }

  private wait(announcedAfter: number): void {
    this.stop()
    this.timers = [
      setTimeout(() => {
        this.status.set(this.label())
      }, announcedAfter),
      setTimeout(() => {
        this.status.set('Máy chủ phản hồi lâu hơn thường lệ. Bạn có thể chờ thêm hoặc tải lại.')
        this.long.set(true)
      }, LONG_WAIT_MS),
    ]
  }

  private stop(): void {
    for (const timer of this.timers) clearTimeout(timer)
  }
}
