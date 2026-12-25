import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router'
import { EXAMPLES } from './examples'

/** The root: names the example on screen (`data-testid="gallery-staff-list"`) for the browser checks. */
@Component({
  selector: 'vs-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet],
  template: `<div [attr.data-testid]="testId()"><router-outlet /></div>`,
})
export class GalleryApp {
  private readonly router = inject(Router)
  private readonly navigation = toSignal(this.router.events)
  protected readonly testId = computed(() => {
    this.navigation()
    const [example = ''] = this.router.url.slice(1).split(/[/?#]/)
    return `gallery-${example || 'index'}`
  })
}

/**
 * The frame of the staff examples: the content column of the application shell (its padding and widths, with the 240 px
 * column from 1024 px), without its navigation, so an example is as wide here as it is in the application.
 */
@Component({
  selector: 'vs-gallery-frame',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  host: { class: 'flex min-h-svh flex-col bg-background lg:flex-row' },
  template: `
    <nav aria-label="Mẫu màn hình" class="shrink-0 border-b border-border bg-surface p-bar lg:w-sidebar lg:border-r lg:border-b-0">
      <a routerLink="/" class="flex h-control-sm items-center px-2 text-label-lg text-primary hover:underline">Mẫu màn hình</a>
      <ul class="hidden lg:block">
        @for (example of examples; track example.path) {
          <li>
            <a
              [routerLink]="'/' + example.path"
              routerLinkActive="bg-primary-container text-on-primary-container"
              ariaCurrentWhenActive="page"
              class="flex min-h-control items-center rounded-sm px-2 text-label-lg text-foreground hover:bg-surface-subtle"
              >{{ example.label }}</a
            >
          </li>
        }
      </ul>
    </nav>
    <div class="min-w-0 flex-1">
      <main id="main" class="mx-auto w-full max-w-content-max px-4 py-5 lg:px-6"><router-outlet /></main>
    </div>
  `,
})
export class GalleryFrame {
  protected readonly examples = EXAMPLES
}
