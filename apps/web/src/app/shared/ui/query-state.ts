import { NgTemplateOutlet } from '@angular/common'
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChild,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  linkedSignal,
  type Signal,
  signal,
  TemplateRef,
  viewChild,
} from '@angular/core'
import { ANNOUNCED_AFTER_MS, LoadingFrame } from './loading-frame'
import { AWAITED_ROWS, ErrorState, LoadingState, OutdatedNotice, TableSkeleton } from './states'

/** What QueryState reads of a query (see core/query). */
export interface QueryLike {
  isPending: Signal<boolean>
  isError: Signal<boolean>
  error: Signal<unknown>
  refetch: () => void
  /** A load is running, also while data is shown. */
  isFetching?: Signal<boolean>
  /** The data shown is from before a load that failed. */
  isOutdated?: Signal<boolean>
  /** A list with headers and a footer of its own, which stay while the rows of new criteria load. */
  keepsFrame?: boolean
}

/** Several queries as one loading and error state: pending or failed while any one is. Loading again asks only for those. */
export function combineQueries(...queries: readonly QueryLike[]): QueryLike {
  const failed = (query: QueryLike) => query.isError() && !query.isOutdated?.()
  return {
    isPending: computed(() => queries.some((query) => query.isPending())),
    isError: computed(() => queries.some((query) => query.isError())),
    error: computed(() => (queries.find(failed) ?? queries.find((query) => query.isError()))?.error()),
    isFetching: computed(() => queries.some((query) => query.isFetching?.())),
    isOutdated: computed(() => queries.some((query) => query.isOutdated?.()) && !queries.some(failed)),
    refetch: () => {
      for (const query of queries) if (query.isPending() || query.isError() || query.isOutdated?.()) query.refetch()
    },
  }
}

/** "Đang cập nhật…" at the edge of the content being loaded again, over it so that nothing moves; not for a quick answer. */
@Component({
  selector: 'vs-updating-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p
      role="status"
      [class]="
        shown()
          ? 'pointer-events-none absolute -top-3 right-3 z-10 rounded-sm border border-border-strong bg-surface px-2 text-body-sm text-foreground'
          : 'sr-only'
      "
    >
      {{ shown() ? 'Đang cập nhật…' : '' }}
    </p>
  `,
})
export class UpdatingStatus {
  protected readonly shown = signal(false)

  constructor() {
    let timer: ReturnType<typeof setTimeout> | undefined
    afterNextRender(() => {
      timer = setTimeout(() => {
        this.shown.set(true)
      }, ANNOUNCED_AFTER_MS)
    })
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(timer)
    })
  }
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
 *
 * The same data loading again keeps the content and says so beside it; when that fails, the content stays, marked as
 * outdated, with a retry. New criteria drop the data at once: a cursor list (`keepsFrame`) then keeps its headers and
 * footer around placeholder rows, any other content gives way to its placeholder.
 */
@Component({
  selector: 'vs-query-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, ErrorState, LoadingFrame, LoadingState, OutdatedNotice, TableSkeleton, UpdatingStatus],
  providers: [{ provide: AWAITED_ROWS, useFactory: () => inject(QueryState).awaited }],
  host: { class: 'relative block' },
  template: `
    @switch (view()) {
      @case ('loading') {
        @if (loading(); as shape) {
          <vs-loading-frame [label]="loadingLabel()" (retry)="query().refetch()">
            <ng-container [ngTemplateOutlet]="shape" />
          </vs-loading-frame>
        } @else if (skeleton(); as shape) {
          <vs-table-skeleton [columns]="shape.columns ?? 4" [rows]="shape.rows ?? 5" />
        } @else {
          <vs-loading-state />
        }
      }
      @case ('error') {
        <vs-error-state [error]="query().error()" [compact]="compact()" (retry)="query().refetch()" />
      }
      @default {
        @if (updating()) {
          <vs-updating-status />
        }
        @if (outdated()) {
          <vs-outdated-notice #notice class="mb-3" (retry)="query().refetch()" />
        }
        <ng-container [ngTemplateOutlet]="content()" />
      }
    }
    <ng-template #rows>
      <vs-loading-frame class="text-left" [label]="loadingLabel()" (retry)="query().refetch()">
        <vs-table-skeleton [header]="false" [columns]="skeleton()?.columns ?? 4" [rows]="skeleton()?.rows ?? 5" />
      </vs-loading-frame>
    </ng-template>
  `,
})
export class QueryState {
  readonly query = input.required<QueryLike>()
  readonly compact = input(false)
  readonly skeleton = input<{ columns?: number; rows?: number }>()
  /** The page's own placeholder, in place of the table skeleton. */
  readonly loading = input<TemplateRef<unknown>>()
  readonly loadingLabel = input('Đang tải…')
  /** For data that decides about stock, orders or money: once it is outdated the error takes its place. */
  readonly currentOnly = input(false)
  protected readonly content = contentChild.required(TemplateRef)
  private readonly rows = viewChild.required<TemplateRef<unknown>>('rows')
  private readonly notice = viewChild<unknown, ElementRef<HTMLElement>>('notice', { read: ElementRef })

  protected readonly outdated = computed(() => this.query().isOutdated?.() ?? false)
  protected readonly updating = computed(() => !this.query().isPending() && (this.query().isFetching?.() ?? false))
  protected readonly view = linkedSignal<{ query: QueryLike; pending: boolean; failed: boolean }, 'loading' | 'error' | 'content'>({
    source: () => {
      const query = this.query()
      return {
        query,
        pending: query.isPending(),
        failed: this.outdated() ? this.currentOnly() : query.isError(),
      }
    },
    computation: ({ query, pending, failed }, previous) => {
      if (pending) return query.keepsFrame && previous?.value === 'content' ? 'content' : 'loading'
      return failed ? 'error' : 'content'
    },
  })
  /** The rows a kept frame waits for. */
  readonly awaited = computed(() => (this.view() === 'content' && this.query().isPending() ? this.rows() : undefined))

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef)
    // The notice goes once the data is there: a focus on its button moves to the content, not to the document.
    effect(() => {
      const notice = this.notice()?.nativeElement
      if (this.outdated() || !notice?.contains(notice.ownerDocument.activeElement)) return
      host.nativeElement.tabIndex = -1
      host.nativeElement.focus({ preventScroll: true })
    })
  }
}
