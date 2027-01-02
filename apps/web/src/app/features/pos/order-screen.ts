import { BreakpointObserver } from '@angular/cdk/layout'
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  type ElementRef,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { FormsModule } from '@angular/forms'
import { Router } from '@angular/router'
import { LucideSearch } from '@lucide/angular'
import type { Branch } from '@vietstar/api-client/operations/branches'
import { type BranchMenuItem, MenuService } from '@vietstar/api-client/operations/menu'
import { type Order, OrderService, PaymentStatus } from '@vietstar/api-client/operations/orders'
import { map } from 'rxjs'
import { P } from '../../core/identity/permissions'
import { formatVnd } from '../../core/operations/values'
import { injectQuery, withdraws } from '../../core/query/query'
import { QueryClient } from '../../core/query/query-client'
import { CurrentUser } from '../../core/session/current-user'
import { QueryState } from '../../shared/ui/query-state'
import { EmptyState } from '../../shared/ui/states'
import { type AddItem, AddItemDialog } from './add-item-dialog'
import { CashDialog } from './cash-dialog'
import { OrderPanel } from './order-panel'
import { PosSession } from './pos-session'
import { PosSubmission } from './pos-submission'
import { PosTag } from './pos-tags'
import { injectPhone, injectPhoneView } from './phone-view'

/** Items whose name contains every word typed, ignoring case and Vietnamese diacritics. */
export function matches(name: string, search: string): boolean {
  const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
  const haystack = plain(name)
  return plain(search)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word))
}

/** Of two answers about the order `id`, the one with the higher version (a later read never undoes a newer command). */
export function newerOrder(a: Order | undefined, b: Order | undefined, id: string): Order | undefined {
  const candidates = [a, b].filter((order): order is Order => order?.id === id)
  return candidates.reduce<Order | undefined>((best, order) => (!best || order.version > best.version ? order : best), undefined)
}

/**
 * The order shown at `branchId`: the newer answer about order `id`, only if it belongs to that branch. An address that
 * names another branch's order shows it as not found there, and nothing can be added to it or paid for it.
 */
export function orderAtBranch(a: Order | undefined, b: Order | undefined, id: string, branchId: string): Order | undefined {
  const order = newerOrder(a, b, id)
  return order?.branchId === branchId ? order : undefined
}

/**
 * The order screen (W8 §3.1–3.2): the branch menu's categories and tiles beside the order. Prices, totals and the
 * order's state come from the server; a line is sent only after the add-item sheet is confirmed. The order's id is in
 * the address (`?order=`), so a reload or a second tab continues the same order.
 */
@Component({
  selector: 'vs-order-screen',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, LucideSearch, QueryState, EmptyState, AddItemDialog, CashDialog, OrderPanel, PosTag],
  host: { class: 'relative flex min-h-0 flex-1 max-md:flex-col', '(document:keydown)': 'shortcut($event)' },
  template: `
    <section
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-pos-gap p-4 max-md:p-2"
      [class.pb-44]="!wide() && !phone()"
      [attr.inert]="phone() && orderOpen() ? '' : null"
      aria-label="Thực đơn"
    >
      <div class="flex flex-wrap items-center gap-pos-gap">
        <div class="flex min-w-0 flex-1 gap-pos-gap overflow-x-auto max-md:basis-full" role="group" aria-label="Danh mục">
          <button
            type="button"
            class="vs-button border"
            [class]="tabClass('')"
            [attr.aria-pressed]="category() === ''"
            (click)="category.set('')"
          >
            Tất cả
          </button>
          @for (c of categories(); track c.categoryId) {
            <button
              type="button"
              class="vs-button border"
              [class]="tabClass(c.categoryId)"
              [attr.aria-pressed]="category() === c.categoryId"
              (click)="category.set(c.categoryId)"
            >
              {{ c.name }}
            </button>
          }
        </div>
        <div class="relative w-56 max-w-full max-md:order-first max-md:w-full">
          <svg lucideSearch class="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted" aria-hidden="true"></svg>
          <label for="pos-search" class="sr-only">Tìm món (phím /)</label>
          <input
            #search
            id="pos-search"
            type="search"
            autocomplete="off"
            placeholder="Tìm món"
            class="h-control w-full rounded-sm border border-border-strong bg-surface pr-3 pl-10"
            [ngModel]="query()"
            (ngModelChange)="query.set($event)"
          />
        </div>
      </div>
      <vs-query-state class="flex min-h-0 flex-1 flex-col" [query]="menu">
        <ng-template>
          @if (items().length === 0) {
            <vs-empty-state
              [title]="query() ? 'Không có món phù hợp' : 'Chi nhánh chưa có món nào để bán'"
              [description]="query() ? 'Thử tìm với từ khác.' : 'Người quản lý đưa món lên thực đơn chi nhánh tại trang Chi nhánh.'"
            />
          }
          <ul
            class="grid min-h-0 grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] content-start gap-pos-gap overflow-y-auto max-md:auto-rows-max"
            aria-label="Món"
            data-tiles
          >
            @for (item of items(); track item.itemId) {
              <li class="flex min-h-pos-tile">
                @if (item.variants.length === 1) {
                  <button
                    type="button"
                    class="flex flex-1 flex-col justify-between rounded-md border border-border bg-surface p-3 text-left enabled:hover:border-border-strong enabled:active:bg-surface-subtle disabled:opacity-45"
                    [disabled]="item.soldOut"
                    (click)="choose(item, item.variants[0]?.variantId)"
                  >
                    <span class="text-label-lg">{{ item.name }}{{ item.variants[0]?.name ? ' · ' + item.variants[0]?.name : '' }}</span>
                    <span class="flex flex-wrap items-center justify-between gap-2">
                      <span class="text-muted tabular-nums">{{ vnd(item.variants[0]?.priceVnd) }}</span>
                      @if (item.soldOut) {
                        <vs-pos-tag text="Hết hàng" tone="warning" icon="alert" />
                      }
                    </span>
                  </button>
                } @else {
                  <div
                    class="relative flex flex-1 flex-col justify-between gap-2 rounded-md border border-border bg-surface p-3 has-[[data-item]:enabled:active]:bg-surface-subtle has-[[data-item]:enabled:hover]:border-border-strong"
                  >
                    <span class="flex flex-wrap items-center justify-between gap-2">
                      <!-- The whole tile answers a tap: outside the sizes it opens the sheet, where the size is chosen. -->
                      <button
                        type="button"
                        data-item
                        class="text-left text-label-lg after:absolute after:inset-0 after:rounded-md disabled:opacity-45"
                        [disabled]="item.soldOut"
                        [attr.aria-label]="item.name + ', chọn cỡ'"
                        (click)="choose(item)"
                      >
                        {{ item.name }}
                      </button>
                      @if (item.soldOut) {
                        <vs-pos-tag text="Hết hàng" tone="warning" icon="alert" />
                      }
                    </span>
                    <div class="pointer-events-none relative z-1 grid grid-cols-[repeat(auto-fit,minmax(4.25rem,1fr))] gap-pos-gap">
                      @for (variant of item.variants; track variant.variantId) {
                        <button
                          type="button"
                          class="vs-button vs-button-secondary pointer-events-auto h-auto min-h-control flex-col gap-0 px-1 py-1 text-body-sm tabular-nums"
                          [disabled]="item.soldOut"
                          [attr.aria-label]="item.name + ' cỡ ' + variant.name + ', ' + vnd(variant.priceVnd) + ' đồng'"
                          (click)="choose(item, variant.variantId)"
                        >
                          <span class="font-semibold">{{ variant.name }}</span>&ngsp;
                          <span>{{ vnd(variant.priceVnd) }}</span>
                        </button>
                      }
                    </div>
                  </div>
                }
              </li>
            }
          </ul>
        </ng-template>
      </vs-query-state>
    </section>
    @if (orderId() && !order()) {
      <!-- The order in the address is still loading or failed to load: nothing may be added to it until it is shown. -->
      <section [class]="panelClass() + ' bg-surface'" aria-label="Đơn hàng">
        <vs-query-state [query]="loaded" [compact]="true">
          <ng-template>
            <vs-empty-state title="Không tìm thấy đơn hàng" description="Đơn trong địa chỉ không còn mở tại chi nhánh này." />
          </ng-template>
        </vs-query-state>
        <div class="p-3">
          <button type="button" class="vs-button vs-button-secondary w-full" [disabled]="!!submission.pending()" (click)="startNew()">
            Đơn mới
          </button>
        </div>
      </section>
    } @else {
      <vs-order-panel
        [class]="panelClass()"
        [order]="order()"
        [branchCode]="branch().code"
        [canCollect]="canCollect()"
        [recoverable]="recoverable()"
        [outdated]="outdated()"
        (retry)="loaded.refetch()"
        [busy]="adding()"
        [held]="!!submission.pending()"
        [wide]="wide()"
        [phone]="phone()"
        [expanded]="orderOpen()"
        (toggled)="toggleOrder()"
        [added]="added()"
        (startNew)="startNew()"
        (pay)="paying.set(true)"
      />
    }
    <vs-add-item-dialog
      [sheet]="phone()"
      [open]="!!target()"
      [item]="target()?.item"
      [tapped]="target()?.variantId"
      [pending]="adding()"
      [error]="addError()"
      (added)="add($event)"
      (closed)="target.set(undefined)"
    />
    @if (order(); as o) {
      <vs-cash-dialog
        [order]="o"
        [open]="paying()"
        [outdated]="outdated()"
        (retry)="loaded.refetch()"
        (collected)="paid()"
        (closed)="paymentClosed($event.paid)"
      />
    }
  `,
})
export class OrderScreen {
  private readonly router = inject(Router)
  private readonly session = inject(PosSession)
  private readonly currentUser = inject(CurrentUser)
  private readonly queries = inject(QueryClient)
  private readonly destroyed = inject(DestroyRef)
  readonly branch = input.required<Branch>()
  /** The order in the address, if any. */
  readonly orderId = input<string>()
  /** The layer a phone shows over the menu, from the address. */
  readonly view = input<string>()

  protected readonly vnd = formatVnd
  protected readonly wide = toSignal(
    inject(BreakpointObserver)
      .observe('(min-width: 1024px)')
      .pipe(map((state) => state.matches)),
    { initialValue: true },
  )
  protected readonly phone = injectPhone()
  private readonly phoneView = injectPhoneView(this.view, this.orderId)
  /** The lines are open on a portrait tablet; a phone keeps that in its address. */
  private readonly unfolded = signal(false)
  protected readonly orderOpen = computed(() => (this.phone() ? this.view() === 'order' : this.unfolded()))
  /** On a phone, what the last confirmation added and to which ticket. */
  protected readonly added = signal('')
  protected readonly canCollect = computed(() => this.currentUser.canAt(P.paymentsCollect, this.branch().id))
  /** A payment of the shown order has no answer yet (the POS session keeps it). */
  protected readonly recoverable = computed(() => {
    const order = this.order()
    return !!order && this.session.pendingCash()?.orderId === order.id
  })
  protected readonly panelClass = computed(() => {
    if (this.wide()) return 'w-[25rem] shrink-0 border-l border-border'
    if (!this.phone()) return 'fixed inset-x-0 bottom-0 z-10 max-h-[70svh] border-t border-border'
    return this.orderOpen() ? 'absolute inset-0 z-20' : 'shrink-0 border-t border-border'
  })
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('search')

  protected readonly menu = injectQuery(() => ({ method: MenuService.method.getBranchMenu, input: { branchId: this.branch().id } }))
  protected readonly categories = computed(() => this.menu.data()?.menu?.categories ?? [])
  protected readonly category = linkedSignal({ source: () => this.branch().id, computation: () => '' })
  protected readonly query = signal('')
  protected readonly items = computed(() =>
    this.categories()
      .filter((c) => !this.category() || c.categoryId === this.category())
      .flatMap((c) => c.items)
      .filter((item) => matches(item.name, this.query())),
  )

  protected readonly loaded = injectQuery(() => {
    const id = this.orderId()
    return id ? { method: OrderService.method.getOrder, input: { orderId: id } } : null
  })
  /** The newest answer about the order: a command's response, or the loaded order, whichever has the higher version. */
  private readonly latest = linkedSignal<number, Order | undefined>({ source: this.queries.generation, computation: () => undefined })
  protected readonly order = computed(() => {
    const id = this.orderId()
    // Refused or gone, as the server now says: an earlier answer does not stand in for it.
    if (!id || withdraws(this.loaded.error())) return undefined
    return orderAtBranch(this.latest(), this.loaded.data()?.order, id, this.branch().id)
  })

  /** The last read of the order failed: whether the order shown is still so is not known. */
  protected readonly outdated = computed(() => this.loaded.isError() || this.loaded.isOutdated())

  protected readonly target = linkedSignal<string, { item: BranchMenuItem; variantId?: string } | undefined>({
    source: () => this.branch().id,
    computation: () => undefined,
  })
  protected readonly submission = inject(PosSubmission)
  protected readonly adding = this.submission.sending
  protected readonly addError = signal<unknown>(undefined)
  /** For the order it was opened for only: another one in the address closes it. */
  protected readonly paying = linkedSignal({ source: () => this.orderId(), computation: () => false })
  constructor() {
    // Back took the sheet's history entry away: the sheet goes with it. The other way round, a sheet that closed
    // takes its entry along.
    let sheet = false
    effect(() => {
      const shown = this.view() === 'item'
      const target = this.target()
      untracked(() => {
        // A line on its way keeps its sheet, which shows how it ended.
        if (sheet && !shown && !this.adding()) this.target.set(undefined)
        else if (shown && !target) this.phoneView.close()
        sheet = shown
      })
    })
    effect(() => {
      const order = this.loaded.data()?.order
      if (order) {
        untracked(() => {
          this.remember(order)
        })
      }
    })
  }

  protected tabClass(id: string): string {
    return this.category() === id
      ? 'border-primary bg-primary-container text-on-primary-container'
      : 'border-border-strong bg-surface text-foreground hover:bg-surface-subtle'
  }

  /** `/` focuses the search, unless the user is typing somewhere; a held Enter presses a tile once. */
  protected shortcut(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null
    // An Enter still held when the sheet closed is back on the tile: it does not open the sheet again.
    if (event.key === 'Enter' && event.repeat && target?.closest('[data-tiles]')) event.preventDefault()
    if (event.key !== '/' || target?.closest('input, textarea, select, [contenteditable], [role="dialog"]')) return
    event.preventDefault()
    this.searchInput()?.nativeElement.focus()
  }

  protected choose(item: BranchMenuItem, variantId?: string): void {
    // Sold out at the branch: shown, but the server would refuse the line.
    // Nor is anything added while a line is unanswered.
    if (item.soldOut || this.submission.pending()) return
    // A paid order takes no more lines: the next item starts a new order.
    const paid = this.order()?.paymentStatus === PaymentStatus.PAID
    const fresh = paid ? this.startNew() : undefined
    if (!paid && this.orderId() && !this.order()) return
    this.addError.set(undefined)
    this.added.set('')
    this.target.set({ item, variantId })
    if (!this.phone()) return
    // The sheet's history entry goes on top of the counter's: pushed once the paid order has left the address.
    if (!fresh) this.phoneView.open('item')
    else
      void fresh.then(() => {
        if (this.target()) this.phoneView.open('item')
      })
  }

  protected toggleOrder(): void {
    if (!this.phone()) this.unfolded.update((open) => !open)
    else if (this.orderOpen()) this.phoneView.close()
    else this.phoneView.open('order')
  }

  protected async add(item: AddItem): Promise<void> {
    // One confirmation adds one line: a second tap while it is sent, or just after the sheet closed, adds nothing.
    const target = this.target()
    if (this.adding() || !target) return
    this.addError.set(undefined)
    const branchId = this.branch().id
    // In one order whatever the order of the taps, so the same choice confirmed again is a retry.
    const modifierIds = item.modifierIds.toSorted((a, b) => a.localeCompare(b))
    const line = { variantId: item.variantId, quantity: item.quantity, note: item.note, modifierIds }
    const variant = target.item.variants.find((v) => v.variantId === item.variantId)
    const label = `${item.quantity} × ${target.item.name}${variant?.name ? ' · ' + variant.name : ''}`
    try {
      const order = await this.submission.submit(this.orderId(), line, label, (created) => this.show(created, branchId))
      // Nothing sent: another line is unanswered, which the notice above says.
      if (order) {
        this.remember(order)
        this.session.report(undefined)
        if (this.outdated()) this.loaded.refetch()
        this.added.set(`Đã thêm ${label} vào vé ${order.ticket}`)
      }
      this.target.set(undefined)
    } catch (error) {
      this.addError.set(error)
      this.session.report(error)
      // The open sheet says why; only a sheet that is gone leaves that to the notice.
      if (this.target() && !this.destroyed.destroyed) {
        this.submission.refused.set(undefined)
        // Back during the send took the sheet's history entry: give it one, or the next Back leaves the counter.
        if (this.phone() && this.view() !== 'item') this.phoneView.open('item')
      }
      // Whether the line was added is unknown or refused: show the order as the server has it.
      if (this.orderId()) this.loaded.refetch()
    }
  }

  /** Puts the order the first line created in the address. */
  private async show(order: Order, branchId: string): Promise<void> {
    this.remember(order)
    // The user may have left meanwhile: the address of another branch or page takes no order of this one.
    if (this.destroyed.destroyed || this.branch().id !== branchId) return
    await this.router.navigate([], { queryParams: { order: order.id }, queryParamsHandling: 'merge', replaceUrl: true })
  }

  /** Keeps `order` unless an answer already shown for the same order is newer. */
  private remember(order: Order | undefined): void {
    if (order) this.latest.update((shown) => newerOrder(shown, order, order.id))
  }

  protected startNew(): Promise<boolean> | undefined {
    if (this.submission.pending()) return undefined
    this.phoneView.forget()
    this.added.set('')
    this.latest.set(undefined)
    return this.router.navigate([], { queryParams: {}, replaceUrl: true })
  }

  protected paid(): void {
    this.loaded.refetch()
  }

  protected paymentClosed(paid: boolean): void {
    this.paying.set(false)
    if (paid) void this.startNew()
    // A payment without an answer: show the order as the server has it (paid, if the payment was taken).
    else if (this.recoverable()) this.loaded.refetch()
  }
}
