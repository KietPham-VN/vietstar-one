import { ChangeDetectionStrategy, Component, input } from '@angular/core'

// A component with a `title` input drops the attribute of the same name: Angular also writes `title="…"` on the element,
// and the browser would show it as a hint over everything inside. ESLint asks for the binding (apps/web/eslint.config.js).

/**
 * Page title row: compact headline, optional meta (code, status badge) and
 * actions. Project `[vsMeta]`, `[vsActions]` and `[vsLeading]` content.
 *
 * The title line is as tall as a button (`h-9`, the 36 px control height), so
 * the actions line up with the title rather than with the top of its text, and
 * the title has no margin (NG-ZORRO gives headings a bottom margin of 0.5em).
 * On a narrow screen the actions wrap under the title.
 */
@Component({
  selector: 'vs-page-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.title]': 'null', class: 'mb-section flex flex-wrap items-start justify-between gap-x-4 gap-y-3' },
  template: `
    <div class="flex min-w-0 items-start gap-3">
      <ng-content select="[vsLeading]" />
      <div class="min-w-0 space-y-1">
        <div class="flex min-h-9 flex-wrap items-center gap-2">
          <h1 class="m-0 text-headline-lg text-foreground">{{ title() }}</h1>
          <ng-content select="[vsMeta]" />
        </div>
        @if (description()) {
          <p class="text-body-md text-muted">{{ description() }}</p>
        }
      </div>
    </div>
    <div class="flex min-h-9 flex-wrap items-center gap-actions empty:hidden"><ng-content select="[vsActions]" /></div>
  `,
})
export class PageHeader {
  readonly title = input.required<string>()
  readonly description = input<string>()
}

/** Flat bordered section; use sparingly instead of nesting cards. */
@Component({
  selector: 'vs-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.title]': 'null', class: 'block overflow-hidden rounded-md border border-border bg-surface' },
  template: `
    @if (title()) {
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-border px-panel py-bar">
        <div class="min-w-0 space-y-0.5">
          <h2 class="text-headline-sm text-foreground">{{ title() }}</h2>
          @if (description()) {
            <p class="text-body-sm text-muted">{{ description() }}</p>
          }
        </div>
        <div class="flex flex-wrap items-center gap-actions empty:hidden"><ng-content select="[vsActions]" /></div>
      </div>
    }
    <ng-content />
  `,
})
export class Panel {
  readonly title = input<string>()
  readonly description = input<string>()
}
