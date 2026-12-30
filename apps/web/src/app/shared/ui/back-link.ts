import { ChangeDetectionStrategy, Component, input } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucideArrowLeft } from '@lucide/angular'
import { injectListAddress } from '../../core/routing/list-address'

/**
 * The way back from a detail or create page, first on the page and outside what loads, so it is there while the page
 * waits and after a failure. It names the page it leads to and opens a list as it was left: search, filters and order.
 * Below 768 px the top bar has the same way back in the breadcrumb's place, so it stands there only once.
 * Staff pages only: the public website does not load it.
 */
@Component({
  selector: 'vs-back-link',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideArrowLeft],
  host: { class: 'mb-section hidden md:flex' },
  template: `
    <a [routerLink]="address()" class="inline-flex items-center gap-1.5 text-label-lg text-primary underline-offset-2 hover:underline">
      <svg lucideArrowLeft class="size-4 shrink-0" aria-hidden="true"></svg>
      <span><span class="sr-only">Quay lại </span>{{ label() }}</span>
    </a>
  `,
})
export class BackLink {
  /** The path of the list or the record above this page. */
  readonly to = input.required<string>()
  readonly label = input.required<string>()
  protected readonly address = injectListAddress(this.to)
}
