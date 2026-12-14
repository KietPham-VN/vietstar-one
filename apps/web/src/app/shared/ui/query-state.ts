import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, contentChild, input, type Signal, TemplateRef } from '@angular/core'
import { ErrorState, LoadingState, TableSkeleton } from './states'

/** What QueryState reads of a query (see core/query). */
export interface QueryLike {
  isPending: Signal<boolean>
  isError: Signal<boolean>
  error: Signal<unknown>
  refetch: () => Promise<void>
  /** Infinite queries: only a further page failed; the loaded pages stay. */
  fetchNextPageError?: Signal<unknown>
}

/**
 * The loading or error state of a query, or the projected template once its
 * data is there:
 *
 *     <vs-query-state [query]="users" [skeleton]="{ columns: 5 }">
 *       <ng-template>…</ng-template>
 *     </vs-query-state>
 */
@Component({
  selector: 'vs-query-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, ErrorState, LoadingState, TableSkeleton],
  template: `
    @if (query().isPending()) {
      @if (skeleton(); as shape) {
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
  protected readonly content = contentChild.required(TemplateRef)
}
