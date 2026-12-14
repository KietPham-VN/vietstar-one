import { ChangeDetectionStrategy, Component, input } from '@angular/core'

/**
 * Page title row: compact headline, optional meta (code, status badge) and
 * actions. Project `[vsMeta]`, `[vsActions]` and `[vsLeading]` content.
 */
@Component({
  selector: 'vs-page-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'mb-4 flex flex-wrap items-start justify-between gap-4' },
  template: `
    <div class="flex min-w-0 items-start gap-3">
      <ng-content select="[vsLeading]" />
      <div class="min-w-0 space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <h1 class="text-headline-lg text-foreground">{{ title() }}</h1>
          <ng-content select="[vsMeta]" />
        </div>
        @if (description()) {
          <p class="text-body-md text-muted">{{ description() }}</p>
        }
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-2 empty:hidden"><ng-content select="[vsActions]" /></div>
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
  host: { class: 'block overflow-hidden rounded-md border border-border bg-surface' },
  template: `
    @if (title()) {
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div class="min-w-0 space-y-0.5">
          <h2 class="text-headline-sm text-foreground">{{ title() }}</h2>
          @if (description()) {
            <p class="text-body-sm text-muted">{{ description() }}</p>
          }
        </div>
        <div class="flex flex-wrap items-center gap-2 empty:hidden"><ng-content select="[vsActions]" /></div>
      </div>
    }
    <ng-content />
  `,
})
export class Panel {
  readonly title = input<string>()
  readonly description = input<string>()
}
