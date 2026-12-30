import { Dialog, type DialogRef } from '@angular/cdk/dialog'
import { createGlobalPositionStrategy } from '@angular/cdk/overlay'
import { ChangeDetectionStrategy, Component, computed, inject, Injector, input, signal, type TemplateRef, viewChild } from '@angular/core'
import { Router } from '@angular/router'
import { LucideDynamicIcon, LucidePlus, LucideSearch } from '@lucide/angular'
import type { Destination } from './navigation'

interface Command {
  id: string
  label: string
  group: 'Trang' | 'Thao tác'
  to: string
  keywords: string
  icon: Destination['icon'] | 'plus'
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
}

/**
 * Ctrl+K (or ⌘K) palette over the pages and creation actions this user may
 * open: a combobox over a listbox in a CDK dialog, operated by keyboard. It does not search records, and says so.
 */
@Component({
  selector: 'vs-quick-search',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideSearch, LucidePlus, LucideDynamicIcon],
  host: { '(document:keydown)': 'onGlobalKey($event)' },
  template: `
    <button
      type="button"
      class="flex h-control-sm items-center gap-2 rounded-sm border border-border bg-surface px-2.5 text-body-sm text-muted hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
      aria-keyshortcuts="Control+K"
      (click)="open()"
    >
      <!-- The visible text is the accessible name (WCAG 2.5.3); on narrow screens it stays for assistive technology
           only, and the shortcut is announced through aria-keyshortcuts. -->
      <svg lucideSearch class="size-4" aria-hidden="true"></svg>
      <span class="sr-only md:not-sr-only">Tìm trang, thao tác…</span>
      <kbd
        aria-hidden="true"
        class="hidden rounded-xs border border-border bg-surface-subtle px-1 font-mono text-label-sm text-muted md:inline"
        >Ctrl K</kbd
      >
    </button>
    <ng-template #panel>
      <div class="w-[min(36rem,calc(100vw-2rem))] overflow-hidden rounded-md border border-border bg-surface shadow-overlay">
        <h2 id="quick-search-title" class="sr-only">Tìm trang và thao tác</h2>
        <div class="flex items-center gap-2 border-b border-border px-3">
          <svg lucideSearch class="size-4 text-faint"></svg>
          <input
            #search
            type="text"
            role="combobox"
            aria-autocomplete="list"
            [attr.aria-expanded]="results().length > 0"
            aria-controls="quick-search-list"
            aria-labelledby="quick-search-title"
            [attr.aria-activedescendant]="activeId()"
            placeholder="Tìm trang, thao tác…"
            class="h-11 w-full bg-transparent text-body-md text-foreground outline-none"
            [value]="term()"
            (input)="setTerm(search.value)"
            (keydown)="onKey($event)"
          />
        </div>
        <ul
          id="quick-search-list"
          role="listbox"
          aria-label="Kết quả"
          class="max-h-[min(20rem,60vh)] overflow-y-auto p-1"
          [class.hidden]="results().length === 0"
        >
          @for (item of results(); track item.id; let index = $index) {
            @if (index === 0 || results()[index - 1]?.group !== item.group) {
              <li role="presentation" class="px-2 pt-2 pb-1 text-label-sm text-muted uppercase">{{ item.group }}</li>
            }
            <li
              role="option"
              [id]="'quick-search-' + item.id"
              [attr.aria-selected]="index === active()"
              tabindex="-1"
              (click)="choose(item)"
              (keydown.enter)="choose(item)"
              (mousemove)="active.set(index)"
              class="flex h-9 cursor-pointer items-center gap-2 rounded-sm px-2 text-body-md text-foreground"
              [class.bg-surface-subtle]="index === active()"
            >
              @if (item.icon === 'plus') {
                <svg lucidePlus class="size-4 text-muted"></svg>
              } @else {
                <svg [lucideIcon]="item.icon" class="size-4 text-muted"></svg>
              }
              {{ item.label }}
            </li>
          }
        </ul>
        <!-- Always there, so that assistive technology announces what appears in it. -->
        <div role="status">
          @if (results().length === 0) {
            <div class="space-y-1 px-4 py-6 text-center">
              <p class="text-body-md text-foreground">Không có trang hoặc thao tác phù hợp.</p>
              <p class="text-body-sm text-muted">Sản phẩm, người dùng và các bản ghi khác được tìm trong từng danh sách.</p>
            </div>
          }
        </div>
      </div>
    </ng-template>
  `,
})
export class QuickSearch {
  private readonly dialog = inject(Dialog)
  private readonly router = inject(Router)
  private readonly injector = inject(Injector)
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel')
  private ref: DialogRef | undefined

  readonly destinations = input.required<readonly Destination[]>()
  readonly actions = input.required<readonly { id: string; to: string; label: string }[]>()

  protected readonly term = signal('')
  protected readonly active = signal(0)
  private readonly commands = computed<Command[]>(() => [
    ...this.destinations().map((d) => ({
      id: d.to.replace(/\W+/g, '-') || 'home',
      label: d.label,
      group: 'Trang' as const,
      to: d.to,
      keywords: d.to,
      icon: d.icon,
    })),
    ...this.actions().map((a) => ({
      id: a.id,
      label: a.label,
      group: 'Thao tác' as const,
      to: a.to,
      keywords: a.to,
      icon: 'plus' as const,
    })),
  ])
  protected readonly results = computed(() => {
    const term = normalize(this.term().trim())
    return term ? this.commands().filter((c) => normalize(`${c.label} ${c.keywords}`).includes(term)) : this.commands()
  })
  protected readonly activeId = computed(() => {
    const item = this.results()[this.active()]
    return item ? `quick-search-${item.id}` : null
  })

  protected onGlobalKey(event: KeyboardEvent): void {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      this.open()
    }
  }

  protected open(): void {
    if (this.ref) return
    this.term.set('')
    this.active.set(0)
    this.ref = this.dialog.open(this.panel(), {
      role: 'dialog',
      ariaLabelledBy: 'quick-search-title',
      ariaModal: true,
      autoFocus: 'first-tabbable',
      restoreFocus: true,
      backdropClass: 'vs-dialog-backdrop',
      // A fixed distance from the top: in the middle, the field would move as the number of results changes.
      positionStrategy: createGlobalPositionStrategy(this.injector).centerHorizontally().top('10vh'),
    })
    this.ref.closed.subscribe(() => (this.ref = undefined))
  }

  protected setTerm(value: string): void {
    this.term.set(value)
    this.active.set(0)
  }

  protected onKey(event: KeyboardEvent): void {
    const count = this.results().length
    if (event.key === 'ArrowDown' && count > 0) {
      event.preventDefault()
      this.active.set((this.active() + 1) % count)
    } else if (event.key === 'ArrowUp' && count > 0) {
      event.preventDefault()
      this.active.set((this.active() - 1 + count) % count)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const item = this.results()[this.active()]
      if (item) this.choose(item)
    }
  }

  protected choose(item: Command): void {
    this.ref?.close()
    void this.router.navigateByUrl(item.to)
  }
}
