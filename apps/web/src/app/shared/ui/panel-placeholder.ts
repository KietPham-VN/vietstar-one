import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core'
import { TableSkeleton } from './states'

/**
 * A panel of a detail page before its record is there: a heading over fields, or over a table with the columns the real
 * one has. The page puts these in the grid it uses for the panels themselves, inside a loading frame.
 */
@Component({
  selector: 'vs-panel-placeholder',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TableSkeleton],
  host: { class: 'block overflow-hidden rounded-md border border-border bg-surface' },
  template: `
    <div class="flex h-11 items-center border-b border-border px-panel"><div class="vs-skeleton h-3 w-40"></div></div>
    @if (columns(); as columns) {
      <vs-table-skeleton [columns]="columns" [rows]="rows()" />
    } @else {
      <div [class]="'grid gap-fields p-panel ' + layout()">
        @for (field of list(); track field) {
          <div class="space-y-1.5" data-placeholder="field">
            <div class="flex h-4.5 items-center"><div class="vs-skeleton h-3 w-24"></div></div>
            <div class="vs-skeleton h-control w-full"></div>
          </div>
        }
      </div>
    }
  `,
})
export class PanelPlaceholder {
  readonly fields = input(2)
  /** The columns of the fields, as the panel's own grid classes; one below the other without it. */
  readonly layout = input('')
  /** A table instead of fields, with this many columns. */
  readonly columns = input<number>()
  readonly rows = input(3)
  protected readonly list = computed(() => Array.from({ length: this.fields() }, (_, index) => index))
}

/** The tabs of a detail page before its record is there, over the open one, which the page projects. */
@Component({
  selector: 'vs-tabs-placeholder',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="mb-4 flex h-11 items-center gap-8 border-b border-border">
      @for (tab of [1, 2, 3]; track tab) {
        <div class="vs-skeleton h-3 w-20"></div>
      }
    </div>
    <ng-content />
  `,
})
export class TabsPlaceholder {}
