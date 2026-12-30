import { ChangeDetectionStrategy, Component, input } from '@angular/core'
import type { Recipe } from '@vietstar/api-client/operations/recipes'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { formatQuantity } from '../../../core/operations/values'
import { DateTime } from '../../../shared/ui/form-field'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { modesText } from './recipe-draft'

/** A published version's lines, read-only: ingredient, quantity in its base unit and the service modes. */
@Component({
  selector: 'vs-recipe-lines',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTableModule, TableScroll],
  template: `
    <vs-table-scroll>
      <nz-table #lines [nzData]="recipe().lines" [nzFrontPagination]="false" [nzShowPagination]="false" nzSize="middle">
        <caption class="sr-only">
          {{ caption() }}
        </caption>
        <thead>
          <tr>
            <th>Nguyên liệu</th>
            <th class="text-right">Định lượng</th>
            <th>Áp dụng cho</th>
          </tr>
        </thead>
        <tbody>
          @for (line of lines.data; track $index) {
            <tr>
              <td>{{ line.ingredientName }}</td>
              <td class="text-right tabular-nums">{{ quantity(line.quantity?.milli, line.baseUnit) }}</td>
              <td>{{ modes(line.serviceModes) }}</td>
            </tr>
          }
        </tbody>
      </nz-table>
    </vs-table-scroll>
  `,
})
export class RecipeLines {
  readonly recipe = input.required<Recipe>()
  readonly caption = input.required<string>()
  protected readonly quantity = formatQuantity
  protected readonly modes = modesText
}

/**
 * Versions of a recipe, newest first, each opened to read its lines. The version that applies now is marked; a
 * withdrawn branch version says when it was withdrawn.
 */
@Component({
  selector: 'vs-recipe-versions',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTagModule, DateTime, RecipeLines],
  template: `
    <ol class="divide-y divide-border" [attr.aria-label]="label()">
      @for (version of versions(); track version.id) {
        <li>
          <details>
            <summary class="flex cursor-pointer flex-wrap items-center gap-2 px-4 py-2">
              <span class="text-label-lg text-foreground">Phiên bản {{ version.version }}</span>
              <span class="text-body-sm text-muted">Ban hành lúc <vs-date-time [value]="version.publishedAt" /></span>
              @if (version.id === effectiveId()) {
                <nz-tag nzColor="success">Đang áp dụng</nz-tag>
              }
              @if (version.withdrawnAt) {
                <nz-tag>Đã rút lúc <vs-date-time [value]="version.withdrawnAt" /></nz-tag>
              }
            </summary>
            <vs-recipe-lines [recipe]="version" [caption]="label() + ': phiên bản ' + version.version" />
          </details>
        </li>
      }
    </ol>
  `,
})
export class RecipeVersions {
  readonly versions = input.required<readonly Recipe[]>()
  /** The version in force, marked as such. */
  readonly effectiveId = input<string>()
  readonly label = input.required<string>()
}
