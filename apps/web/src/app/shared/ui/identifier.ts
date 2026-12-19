import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from '@angular/core'
import { LucideCheck, LucideCopy } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'

/** Characters kept from the end of a long identifier (the random part of a UUIDv7; its start is the timestamp). */
const TAIL = 8

/** A long identifier shortened for scanning: `…` and its last characters. Short values stay whole. */
export function shortId(value: string): string {
  return value.length > TAIL + 1 ? `…${value.slice(-TAIL)}` : value
}

/**
 * A long technical identifier (UUID) shown short, with the full value on hover and a button that copies it exactly.
 * Project content to show the short value differently (as a link, for example); `shortId` gives the text.
 */
@Component({
  selector: 'vs-identifier',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideCheck, LucideCopy, NzButtonModule],
  host: { class: 'inline-flex max-w-full items-center gap-1 align-middle' },
  template: `
    <span class="min-w-0" [attr.title]="value()">
      <ng-content>
        <code class="font-mono text-mono-sm">{{ short() }}</code>
      </ng-content>
    </span>
    <button
      nz-button
      nzType="text"
      nzSize="small"
      type="button"
      class="shrink-0 text-muted"
      [attr.aria-label]="'Sao chép ' + label() + ' ' + value()"
      [attr.title]="'Sao chép ' + label()"
      (click)="copy()"
    >
      @if (copied()) {
        <svg lucideCheck class="size-3.5" aria-hidden="true"></svg>
      } @else {
        <svg lucideCopy class="size-3.5" aria-hidden="true"></svg>
      }
    </button>
  `,
})
export class Identifier {
  readonly value = input.required<string>()
  /** What the value is, in words, for the copy button ("mã yêu cầu"). */
  readonly label = input.required<string>()
  private readonly notify = inject(NzMessageService)
  private readonly destroyRef = inject(DestroyRef)
  protected readonly short = computed(() => shortId(this.value()))
  protected readonly copied = signal(false)
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor() {
    this.destroyRef.onDestroy(() => {
      clearTimeout(this.timer)
    })
  }

  protected async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.value())
    } catch {
      this.notify.error('Không sao chép được mã. Trình duyệt không cho phép truy cập bộ nhớ tạm.')
      return
    }
    this.notify.success('Đã sao chép.')
    this.copied.set(true)
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.copied.set(false)
    }, 2000)
  }
}
