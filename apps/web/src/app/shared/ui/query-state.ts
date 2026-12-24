import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, contentChild, input, type Signal, TemplateRef } from '@angular/core'
import { LoadingFrame } from './loading-frame'
import { ErrorState, LoadingState, TableSkeleton } from './states'

/** What QueryState reads of a query (see core/query). */
export interface QueryLike {
  isPending: Signal<boolean>
  isError: Signal<boolean>
  error: Signal<unknown>
  refetch: () => void
}

/**
 * The loading or error state of a query, or the projected template once its
 * data is there:
 *
 *     <vs-query-state [query]="users" [skeleton]="{ columns: 5 }">
 *       <ng-template>…</ng-template>
 *     </vs-query-state>
 *
 * A page whose content is not a plain table gives the shape of its own placeholder, shown inside a loading frame
 * (`vs-loading-frame`: status, delay, long wait):
 *
 *     <vs-query-state [query]="leads" [loading]="shape" loadingLabel="Đang tải yêu cầu…">…</vs-query-state>
 *     <ng-template #shape><vs-leads-loading /></ng-template>
 */
@Component({
  selector: 'vs-query-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, ErrorState, LoadingFrame, LoadingState, TableSkeleton],
  template: `
    @if (query().isPending()) {
      @if (loading(); as shape) {
        <vs-loading-frame [label]="loadingLabel()" (retry)="query().refetch()">
          <ng-container [ngTemplateOutlet]="shape" />
        </vs-loading-frame>
      } @else if (skeleton(); as shape) {
        <vs-table-skeleton [columns]="shape.columns ?? 4" [rows]="shape.rows ?? 5" />
      } @else {
        <vs-loading-state />
      }
    } @else if (query().isError()) {
      <vs-error-state [error]="query().error()" [compact]="compact()" (retry)="query().refetch()" />
    } @else {
      <ng-container [ngTemplateOutlet]="content()" />
    }
  `,
})
export class QueryState {
  readonly query = input.required<QueryLike>()
  readonly compact = input(false)
  readonly skeleton = input<{ columns?: number; rows?: number }>()
  /** The page's own placeholder, in place of the table skeleton. */
  readonly loading = input<TemplateRef<unknown>>()
  readonly loadingLabel = input('Đang tải…')
  protected readonly content = contentChild.required(TemplateRef)
}
