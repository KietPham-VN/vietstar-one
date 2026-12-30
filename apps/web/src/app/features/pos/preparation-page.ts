import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  DOCUMENT,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core'
import { Code } from '@connectrpc/connect'
import { LucideClock, LucideInfo } from '@lucide/angular'
import { LineStatus, type Order, OrderService } from '@vietstar/api-client/operations/orders'
import { RouterLink } from '@angular/router'
import { connectCode } from '../../core/errors'
import { P } from '../../core/identity/permissions'
import { fingerprintOf } from '../../core/forms/idempotency'
import { pollWhileVisible } from '../../core/query/poll'
import { injectMutation, injectQuery } from '../../core/query/query'
import { QueryClient } from '../../core/query/query-client'
import { ErrorAlert } from '../../shared/ui/alerts'
import { QueryState } from '../../shared/ui/query-state'
import { EmptyState } from '../../shared/ui/states'
import { PosSession } from './pos-session'
import { PaymentTag, PreparationTag } from './pos-tags'
import { applyOrder, freshBoard, mergeBoard, PREP_FILTERS, type PrepCard, type PrepFilter, waitingMinutes } from './prep-board'

const POLL_MS = 10_000
/** How long a card takes no tap after its step changed: the button of the next step is in the same place. */
const SETTLE_MS = 1_000
/** The step each status waits for. Its button has the look of the status it ends, so a card that moved on is seen to have. */
const ACTIONS: Partial<Record<LineStatus, { label: string; method: 'start' | 'prepared' | 'served'; look: string }>> = {
  [LineStatus.CREATED]: { label: 'Bắt đầu pha', method: 'start', look: 'vs-button-primary' },
  [LineStatus.PREPARING]: { label: 'Pha xong', method: 'prepared', look: 'border border-info bg-info-container text-on-info-container' },
  [LineStatus.PREPARED]: {
    label: 'Đã giao khách',
    method: 'served',
    look: 'border border-success bg-success-container text-on-success-container',
  },
}

const time = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' })

/**
 * The preparation list (W8 §3.4): a card per line not yet served, oldest order first, one action per card. Starting
 * preparation deducts the recipe from stock once; each action carries its own idempotency key, so a double tap or a
 * resend never deducts twice. The list polls and never moves a card under the user's finger.
 */
@Component({
  selector: 'vs-preparation-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideClock, LucideInfo, ErrorAlert, QueryState, EmptyState, PaymentTag, PreparationTag],
  host: { class: 'flex min-h-0 flex-1 flex-col gap-pos-gap p-4' },
  template: `
    <h1 class="sr-only">Pha chế</h1>
    <vs-query-state class="flex min-h-0 flex-1 flex-col gap-pos-gap" [query]="session.branchesQuery">
      <ng-template>
        @if (unavailable()) {
          <div class="mx-auto max-w-lg space-y-4 p-8">
            <vs-empty-state
              title="Không pha chế được tại chi nhánh này"
              description="Chi nhánh không tồn tại, đã ngừng hoạt động hoặc bạn không có quyền pha chế tại đó."
            />
            <a class="vs-button vs-button-secondary" routerLink="/pos">Chọn chi nhánh khác</a>
          </div>
        } @else {
          <div class="flex flex-wrap items-center gap-pos-gap">
            <div class="flex flex-wrap gap-pos-gap" role="group" aria-label="Lọc theo trạng thái">
              @for (f of filters; track f.id) {
                <button
                  type="button"
                  class="vs-button border"
                  [class]="
                    filter() === f.id ? 'border-primary bg-primary-container text-on-primary-container' : 'border-border-strong bg-surface'
                  "
                  [attr.aria-pressed]="filter() === f.id"
                  (click)="filter.set(f.id)"
                >
                  {{ f.label }}{{ refreshedAt() ? ' (' + count(f.id) + ')' : '' }}
                </button>
              }
            </div>
            <span class="ml-auto text-body-sm text-muted tabular-nums" aria-live="polite">{{
              refreshedAt() ? 'Cập nhật ' + refreshedAt() : ''
            }}</span>
            <button type="button" class="vs-button vs-button-secondary" (click)="refresh()">Làm mới</button>
          </div>
          @if (actionError()) {
            <vs-error-alert [error]="actionError()" [overrides]="overrides" />
          }
          <vs-query-state class="flex min-h-0 flex-1 flex-col" [query]="active">
            <ng-template>
              @if (shown().length === 0) {
                <vs-empty-state title="Không có món nào cần pha" description="Món mới sẽ hiện ở đây khi quầy thêm vào đơn." />
              }
              <ul
                class="grid min-h-0 grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] content-start gap-pos-gap overflow-y-auto"
                aria-label="Món cần pha"
              >
                @for (card of shown(); track card.lineId) {
                  <li
                    class="flex flex-col gap-3 rounded-md border bg-surface p-4"
                    [class]="card.changedElsewhere ? 'border-info' : 'border-border'"
                    [attr.aria-label]="'Vé ' + card.ticket + ', ' + card.quantity + ' ' + card.item"
                  >
                    <div class="flex items-baseline justify-between gap-2">
                      <span class="text-headline-md">Vé {{ card.ticket }}</span>
                      <span class="flex items-center gap-1 text-body-sm text-muted tabular-nums">
                        <svg lucideClock class="size-4" aria-hidden="true"></svg>{{ waiting(card) }} phút
                      </span>
                    </div>
                    <div>
                      <p class="text-label-lg" [class.mb-1]="card.modifiers">
                        {{ card.quantity }} × {{ card.item }}{{ card.variant ? ' · ' + card.variant : '' }}
                      </p>
                      @if (card.modifiers) {
                        <p class="text-body-md">{{ card.modifiers }}</p>
                      }
                    </div>
                    @if (card.note) {
                      <p class="text-body-sm text-muted">Ghi chú: {{ card.note }}</p>
                    }
                    <div class="flex flex-wrap gap-2">
                      <vs-payment-tag [status]="card.payment" />
                      <vs-preparation-tag [status]="card.status" />
                    </div>
                    @if (card.changedElsewhere) {
                      <p class="flex items-start gap-2 text-body-sm text-on-info-container">
                        <svg lucideInfo class="mt-0.5 size-4 shrink-0" aria-hidden="true"></svg>Một nhân viên khác vừa cập nhật món này. Làm
                        mới để xem.
                      </p>
                    }
                    @if (action(card); as a) {
                      <button
                        type="button"
                        class="vs-button mt-auto w-full"
                        [class]="a.look"
                        [disabled]="busy() !== null || settling() === card.lineId || card.changedElsewhere || active.isOutdated()"
                        [attr.aria-busy]="busy() === card.lineId"
                        (click)="act(card, a.method)"
                      >
                        @if (busy() === card.lineId) {
                          <span class="vs-spinner" aria-hidden="true"></span>
                        }
                        {{ a.label }}
                      </button>
                    }
                  </li>
                }
              </ul>
            </ng-template>
          </vs-query-state>
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class PreparationPage {
  protected readonly session = inject(PosSession)
  private readonly queries = inject(QueryClient)
  readonly branch = input.required<string>()
  /** The branch list answered and the address names no branch the user may prepare at. */
  protected readonly unavailable = computed(() => this.session.branchesQuery.data() !== undefined && !this.session.branch())

  protected readonly filters = PREP_FILTERS
  protected readonly overrides = {
    [Code.FailedPrecondition]: 'Món này vừa được cập nhật ở nơi khác, hoặc cỡ món chưa có công thức. Làm mới để xem trạng thái mới.',
  }
  protected readonly active = injectQuery(() => {
    const branch = this.session.branch()
    return branch ? { method: OrderService.method.listActiveOrders, input: { branchId: branch.id } } : null
  })
  /** The session and the branch the list is of: nothing on it, and no answer to it, belongs to another one. */
  private readonly board = computed(() => `${String(this.queries.generation())} ${this.session.branch()?.id ?? ''}`)
  protected readonly cards = linkedSignal<string, PrepCard[]>({ source: this.board, computation: () => [] })
  protected readonly filter = signal<PrepFilter>('all')
  protected readonly shown = computed(() => {
    const statuses: readonly LineStatus[] = PREP_FILTERS.find((f) => f.id === this.filter())?.statuses ?? []
    return this.cards().filter((card) => statuses.includes(card.status))
  })
  /** When the list last answered; empty while how many lines wait is not known yet. */
  protected readonly refreshedAt = linkedSignal({ source: this.board, computation: () => '' })
  protected readonly busy = signal<string | null>(null)
  /** The line whose step just changed. */
  protected readonly settling = signal<string | null>(null)
  private settled: ReturnType<typeof setTimeout> | undefined
  protected readonly actionError = linkedSignal<string, unknown>({ source: this.board, computation: () => undefined })
  private readonly start = injectMutation(OrderService.method.startLinePreparation)
  private readonly prepared = injectMutation(OrderService.method.markLinePrepared)
  private readonly served = injectMutation(OrderService.method.markLineServed)
  /** Line versions this screen's own actions produced (the keys, one per line and action, are the POS session's). */
  private readonly own = new Map<string, bigint>()
  private replaceNext = true

  constructor() {
    effect(() => {
      this.session.branchCode.set(this.branch())
      this.session.permission.set(P.ordersPrepare)
    })
    effect(() => {
      const orders = this.active.data()?.orders
      if (!orders) return
      untracked(() => {
        this.cards.set(this.replaceNext ? freshBoard(orders) : mergeBoard(this.cards(), orders, this.own))
        this.replaceNext = false
        this.refreshedAt.set(time.format(Date.now()))
        this.session.report(undefined)
      })
    })
    effect(() => {
      const error = this.active.error()
      if (error) {
        untracked(() => {
          this.session.report(error)
        })
      }
    })
    // A tick never cancels a load still running, and a hidden tab sends nothing (PERF-018).
    const stop = pollWhileVisible(inject(DOCUMENT), {
      intervalMs: POLL_MS,
      busy: () => this.active.isFetching(),
      load: () => {
        this.active.refetch()
      },
    })
    inject(DestroyRef).onDestroy(() => {
      stop()
      clearTimeout(this.settled)
    })
  }

  protected count(id: PrepFilter): number {
    const statuses: readonly LineStatus[] = PREP_FILTERS.find((f) => f.id === id)?.statuses ?? []
    return this.cards().filter((card) => statuses.includes(card.status)).length
  }

  protected waiting(card: PrepCard): number {
    return waitingMinutes(card.orderedAt, this.session.now())
  }

  protected action(card: PrepCard) {
    return ACTIONS[card.status]
  }

  /** The deliberate refresh: the list is rebuilt from the server, marks cleared; branches that did not load are asked for too. */
  protected refresh(): void {
    this.replaceNext = true
    this.actionError.set(undefined)
    if (this.session.branchesQuery.isError()) this.session.branchesQuery.refetch()
    this.active.refetch()
  }

  protected async act(card: PrepCard, method: 'start' | 'prepared' | 'served'): Promise<void> {
    // An old card may show a status the line no longer has, and starting one takes stock: the list is read again first.
    if (this.busy() !== null || this.active.isOutdated()) return
    const board = this.board()
    this.busy.set(card.lineId)
    this.actionError.set(undefined)
    const key = this.session.key(`preparation ${card.lineId}:${method}`)
    const input = { lineId: card.lineId }
    const send = (idempotencyKey: string): Promise<{ order?: Order }> => {
      const request = { ...input, idempotencyKey }
      if (method === 'start') return this.start.mutate(request)
      return method === 'prepared' ? this.prepared.mutate(request) : this.served.mutate(request)
    }
    try {
      const response = await key.run(fingerprintOf({ ...input, method }), send)
      this.session.report(undefined)
      if (response.order) this.applyOwn(response.order)
      this.settle(card.lineId)
    } catch (error) {
      this.session.report(error)
      if (board !== this.board()) return
      this.actionError.set(error)
      if (connectCode(error) === Code.FailedPrecondition) {
        this.cards.update((cards) => cards.map((c) => (c.lineId === card.lineId ? { ...c, changedElsewhere: true } : c)))
      }
    } finally {
      this.busy.set(null)
    }
  }

  private settle(lineId: string): void {
    clearTimeout(this.settled)
    this.settling.set(lineId)
    this.settled = setTimeout(() => {
      this.settling.set(null)
    }, SETTLE_MS)
  }

  private applyOwn(order: Order): void {
    for (const line of order.lines) this.own.set(line.id, line.version)
    this.cards.update((cards) => applyOrder(cards, order))
  }
}
