import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core'
import { NzTableModule } from 'ng-zorro-antd/table'

/** A column of a table that is still loading. */
export interface PlaceholderColumn {
  readonly title: string
  /** The size of each line of a cell, as utility classes ("h-5 w-40"): what the loaded cell takes. */
  readonly lines: readonly string[]
  /** The column's width class; with one, both tables are laid out by the widths (`nzTableLayout`), not by their contents. */
  readonly width?: string
  /** Sorted from its header, whose button makes the header taller. */
  readonly sortable?: boolean
  /** Aligned to the end, as numbers are. */
  readonly end?: boolean
}

/**
 * A staff table before its rows are there: the real column headers over bars the size of the cells. It is an
 * `nz-table` like the one that replaces it, so the header, the cell padding and the scrolling are the same. Shown
 * inside a loading frame, which hides it from assistive technology.
 */
@Component({
  selector: 'vs-table-placeholder',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTableModule],
  host: { class: 'block' },
  template: `
    <nz-table #table [nzData]="rowList()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzTableLayout]="layout()" nzSize="middle">
      <thead>
        <tr>
          @for (column of columns(); track $index) {
            <th [class]="column.width" [class.text-right]="column.end">
              <span [class]="column.sortable ? 'inline-flex min-h-8 items-center' : ''">{{ column.title }}</span>
            </th>
          }
        </tr>
      </thead>
      <tbody>
        @for (row of table.data; track row) {
          <tr>
            @for (column of columns(); track $index) {
              <td>
                @for (line of column.lines; track $index) {
                  <div [class]="'flex items-center ' + line" [class.ml-auto]="column.end"><div class="vs-skeleton h-3 w-full"></div></div>
                }
              </td>
            }
          </tr>
        }
      </tbody>
    </nz-table>
  `,
})
export class TablePlaceholder {
  readonly columns = input.required<readonly PlaceholderColumn[]>()
  readonly rows = input(5)
  protected readonly layout = computed(() => (this.columns().some((column) => column.width) ? 'fixed' : 'auto'))
  protected readonly rowList = computed(() => Array.from({ length: this.rows() }, (_, index) => index))
}
