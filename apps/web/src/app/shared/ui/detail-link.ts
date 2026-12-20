import { ChangeDetectionStrategy, Component, input } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucideChevronRight } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'

/**
 * The last cell of a table row that opens a detail page: a visible `Chi tiết ›` link, so the row reads as openable
 * without hovering. The row's name in the first column links to the same page in `text-primary`.
 */
@Component({
  selector: 'vs-detail-link',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideChevronRight, NzButtonModule],
  template: `
    <a nz-button nzType="link" nzSize="small" class="whitespace-nowrap" [routerLink]="link()" [attr.aria-label]="'Xem chi tiết ' + name()"
      >Chi tiết<svg lucideChevronRight class="size-4" [strokeWidth]="1.75" aria-hidden="true"></svg
    ></a>
  `,
})
export class DetailLink {
  /** The detail page, as `routerLink` commands. */
  readonly link = input.required<readonly unknown[]>()
  /** The row's name, for the link's accessible name. */
  readonly name = input.required<string>()
}
