import type { Browser, Page } from '@playwright/test'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { InventoryService, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { LineStatus, OrderService, PaymentStatus } from '@vietstar/api-client/operations/orders'
import { ShiftService } from '@vietstar/api-client/operations/shifts'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { P, type PermissionCode } from '../src/app/core/identity/permissions'
import { call, type HeldCall, holdCalls, holdRpc } from './held-rpc'
import { adminContext, adminCredentials, expect, expectDashboard, expectKeycloakSignIn, holdSignInRedirect, signIn, test } from './support'
import { branch } from './synthetic-answers'

// Leaving a protected view while an answer it asked for is still on its way (issue #114): by signing out, by losing the
// permission and by switching branch. The view is gone at once, before its successor has anything to show. The request
// for the movements of the stock is cancelled then, so its answer has nobody to reach. Each of these tests runs a second
// time with a stand-in for `fetch` that ignores the cancellation: there the answer does arrive, and brings nothing back.
// The check of the session and a line added at the counter are never cancelled: their answers arrive as they are. Every
// answer is synthetic and given by the test.

/** What only the stock of branch `n` shows. */
const secret = (n: number) => `kho thử ${String(n)}`
const at = timestampFromDate(new Date('2026-12-20T03:00:00Z'))
const balances = (n: number) => ({
  balances: [
    { ingredientId: `g-${String(n)}`, ingredientName: `Cà phê ${secret(n)}`, baseUnit: BaseUnit.GRAM, quantity: { milli: 450_000n } },
  ],
})
type Movements = HeldCall<typeof InventoryService.method.listStockMovements.input, typeof InventoryService.method.listStockMovements.output>
const movements = (n: number) => ({
  movements: [
    {
      id: `m-${String(n)}`,
      ingredientId: `g-${String(n)}`,
      type: StockMovementType.RECEIPT,
      quantity: { milli: 5_000n },
      balanceAfter: { milli: 5_000n },
      reference: `Phiếu ${secret(n)}`,
      occurredAt: at,
    },
  ],
})

/** The stock of branch 1 on screen, while its movements are not answered yet. */
async function openStock(page: Page) {
  const branches = await holdRpc(page, BranchService.method.listBranches, { branches: [branch(1), branch(2)] })
  branches.release()
  const stock = await holdCalls(page, InventoryService.method.listStockBalances)
  const history = await holdCalls(page, InventoryService.method.listStockMovements)
  await page.goto('/operations/stock?branch=E2E-1')
  await (await call(stock, 0)).answer(balances(1))
  await expect(page.getByRole('table', { name: 'Tồn kho hiện tại' })).toContainText(secret(1))
  return { stock, history }
}

/**
 * Answers the first request for the movements and waits until the page shows them: a jump of the clock before that would
 * end the request instead.
 */
async function showHistory(page: Page, history: Movements[]): Promise<void> {
  await (await call(history, 0)).answer(movements(1))
  await expect(page.getByRole('table', { name: 'Lịch sử kho' })).toContainText(secret(1))
}

/**
 * Asks for the movements again, with another filter. A call gives up by itself after 15 s, so one from before a jump of
 * the clock is dead before anything is left.
 */
async function askAgain(page: Page, history: Movements[]): Promise<Movements> {
  await page.getByLabel('Loại', { exact: true }).selectOption('Nhập kho')
  return call(history, 1)
}

/** The reason Angular cancels a query with; a deadline gives "[deadline_exceeded] …" instead. */
const CANCELLED = 'AbortError: The operation was aborted.'

/** What becomes of the request for the movements when the view is left. */
const FATES = [
  { fate: 'its request is cancelled', cancellable: true },
  { fate: 'an answer that arrives all the same brings nothing back', cancellable: false },
]

interface Requests {
  /** Why each unanswered request for the movements was given up. */
  givenUp: string[]
  /** How many answers for the movements reached the page. */
  arrived: number
}

/** From the next document on, notes what becomes of the requests for the movements; `fetch` may ignore a cancellation. */
async function watchMovements(page: Page, cancellable: boolean): Promise<void> {
  await page.addInitScript(
    ([rpc, obeys]) => {
      const send = window.fetch.bind(window)
      const requests: Requests = { givenUp: [], arrived: 0 }
      Object.assign(window, { requests })
      window.fetch = async (input, init) => {
        const signal = init?.signal
        if (!signal || !String(input instanceof Request ? input.url : input).endsWith(rpc)) return send(input, init)
        let waiting = true
        signal.addEventListener('abort', () => {
          if (waiting) requests.givenUp.push(String(signal.reason))
        })
        const response = await send(input, { ...init, signal: obeys ? signal : null })
        const body = await response.arrayBuffer()
        waiting = false
        requests.arrived += 1
        return new Response(body, response)
      }
    },
    [`/${InventoryService.method.listStockMovements.name}`, cancellable] as const,
  )
}

const requests = (page: Page) => page.evaluate(() => (window as unknown as { requests: Requests }).requests)

/**
 * After the view was left: the application cancelled the request for the movements, which had not timed out, so its answer
 * reaches nobody; or, where `fetch` ignores that, the answer arrives and changes nothing.
 */
async function leaveBehind(page: Page, late: Movements, cancellable: boolean, changes: () => Promise<string[]>): Promise<void> {
  await expect.poll(async () => (await requests(page)).givenUp, 'cancelled by leaving').toEqual([CANCELLED])
  const { arrived } = await requests(page)
  if (cancellable) await expect.poll(late.failure).toBe('net::ERR_ABORTED')
  expect(await late.answer(movements(1)), 'the late movements reach the page').toBe(!cancellable)
  await expect.poll(async () => (await requests(page)).arrived).toBe(cancellable ? arrived : arrived + 1)
  await drawn(page)
  expect(await changes(), 'after the late movements').toEqual(['shown', 'gone'])
}

/**
 * Follows `text` from now on, on the page, in its overlays and in its title, however briefly it shows. Returns the
 * changes: `['shown', 'gone']` for what was there, left, and never came back.
 */
async function follow(page: Page, text: string): Promise<() => Promise<string[]>> {
  await page.evaluate((wanted) => {
    const changes: string[] = []
    const note = () => {
      const now = `${document.title} ${document.body.textContent}`.includes(wanted) ? 'shown' : 'gone'
      if (changes.at(-1) !== now) changes.push(now)
    }
    note()
    new MutationObserver(note).observe(document, { childList: true, subtree: true, characterData: true })
    Object.assign(window, { changes })
  }, text)
  return () => page.evaluate(() => (window as unknown as { changes: string[] }).changes)
}

/** Lets the application take in what it was just answered, and draw. */
async function drawn(page: Page): Promise<void> {
  const frame = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
  await frame()
  await frame()
}

const identity = (permissions: readonly PermissionCode[]) => ({
  user: { id: 'u-1', username: 'nhanvien.mau', displayName: 'Nhân viên Mẫu', status: UserStatus.ACTIVE, version: 1n },
  permissions: permissions.map((code) => ({ code, scope: { kind: ScopeKind.GLOBAL } })),
})

/** The administrator in a session of its own, which a test may end; the page's clock is the test's. */
async function ownSession(browser: Browser) {
  const context = await browser.newContext()
  await context.clock.install()
  const page = await context.newPage()
  const { identifier, password } = adminCredentials()
  await signIn(page, identifier, password)
  await expectDashboard(page)
  return { context, page }
}

for (const { fate, cancellable } of FATES) {
  test(`signing out clears this tab and the others at once: ${fate}`, async ({ browser }) => {
    const { context, page } = await ownSession(browser)
    const other = await context.newPage()
    await watchMovements(other, cancellable)
    await watchMovements(page, cancellable)
    const elsewhere = await openStock(other)
    await showHistory(other, elsewhere.history)
    await holdSignInRedirect(other)
    const { history } = await openStock(page)
    await showHistory(page, history)
    // The session is checked again after the idle time: that answer is on its way too, and names the user.
    const checks = await holdCalls(page, AuthService.method.getCurrentUser)
    await page.clock.fastForward('31:00')
    const check = await call(checks, 0)
    const otherLate = await askAgain(other, elsewhere.history)
    const late = await askAgain(page, history)
    const otherChanges = await follow(other, secret(1))
    const changes = await follow(page, secret(1))
    // The document stays until the test lets the sign-out go. Held in the page: a browser answers no more questions about
    // a document whose successor is already on its way.
    await page.evaluate(() => {
      HTMLFormElement.prototype.submit = function (this: HTMLFormElement) {
        const leave = () => {
          this.requestSubmit()
        }
        Object.assign(window, { leave })
      }
    })
    // Still on their way when the view is left.
    expect([(await requests(page)).givenUp, (await requests(other)).givenUp, check.failure()]).toEqual([[], [], undefined])
    await page.getByRole('button', { name: 'Tài khoản' }).click()
    await page.getByRole('menuitem', { name: 'Đăng xuất' }).click()
    await page.waitForFunction(() => 'leave' in window)
    expect(await changes()).toEqual(['shown', 'gone'])
    await expect(page.getByRole('navigation')).toHaveCount(0)
    await leaveBehind(page, late, cancellable, changes)
    const checked = page.waitForResponse('**/GetCurrentUser')
    expect(await check.answer(identity(Object.values(P)))).toBe(true)
    await checked
    await drawn(page)
    expect(await changes(), 'after the late check of the session').toEqual(['shown', 'gone'])
    await expect(page.getByText('Nhân viên Mẫu')).toHaveCount(0)
    await expect(page.getByRole('navigation')).toHaveCount(0)
    // From here on the server answers: the page after a sign-out asks it whether the session is really over.
    await page.unrouteAll()
    await page.evaluate(() => {
      ;(window as unknown as { leave: () => void }).leave()
    })
    await expectKeycloakSignIn(page)

    // The other tab went to sign-in in the same document.
    await expect(other).toHaveURL(/\/login$/)
    expect(await otherChanges()).toEqual(['shown', 'gone'])
    await leaveBehind(other, otherLate, cancellable, otherChanges)
    await expect(other.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập')

    // Back ends at sign-in too.
    await page.goBack()
    await expectKeycloakSignIn(page)
    await context.close()
  })
}

for (const { fate, cancellable } of FATES) {
  test(`a permission lost takes the page with it: ${fate}`, async ({ browser }) => {
    const { context, page } = await adminContext(browser, {}, async (first) => {
      await first.clock.install()
    })
    await watchMovements(page, cancellable)
    const { history } = await openStock(page)
    await showHistory(page, history)
    const checks = await holdCalls(page, AuthService.method.getCurrentUser)
    await page.clock.fastForward('31:00')
    const check = await call(checks, 0)
    const late = await askAgain(page, history)
    const changes = await follow(page, secret(1))
    expect((await requests(page)).givenUp).toEqual([])
    const others = Object.values(P).filter((code) => code !== P.stockRead)
    await check.answer(identity(others))
    await expect(page.getByTestId('permission-denied')).toBeVisible()
    expect(await changes()).toEqual(['shown', 'gone'])
    await leaveBehind(page, late, cancellable, changes)
    await expect(page.getByTestId('permission-denied')).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Tồn kho' })).toHaveCount(0)

    // Another page and Back bring nothing back either.
    await page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Tổng quan' }).click()
    await expectDashboard(page)
    await page.goBack()
    await expect(page.getByTestId('permission-denied')).toBeVisible()
    expect(await changes()).toEqual(['shown', 'gone'])
    await context.close()
  })
}

for (const { fate, cancellable } of FATES) {
  test(`another branch drops the stock of the one before at once: ${fate}`, async ({ adminPage: page }) => {
    await watchMovements(page, cancellable)
    const { stock, history } = await openStock(page)
    const late = await call(history, 0)
    const changes = await follow(page, secret(1))
    expect((await requests(page)).givenUp).toEqual([])
    await page.getByLabel('Chi nhánh', { exact: true }).selectOption('E2E-2')
    await expect(page).toHaveURL(/branch=E2E-2/)
    // Nothing of the second branch is known yet.
    const next = await call(stock, 1)
    expect(next.request.branchId).toBe('b-2')
    expect(await changes()).toEqual(['shown', 'gone'])
    await leaveBehind(page, late, cancellable, changes)

    await next.answer(balances(2))
    const nextHistory = await call(history, 1)
    expect(nextHistory.request.branchId).toBe('b-2')
    await nextHistory.answer(movements(2))
    await expect(page.getByRole('table', { name: 'Tồn kho hiện tại' })).toContainText(secret(2))
    await expect(page.getByRole('table', { name: 'Lịch sử kho' })).toContainText(secret(2))
    expect(await changes()).toEqual(['shown', 'gone'])
  })
}

test('signing out in another tab clears the counter at once, and the line being added does not bring the order back', async ({ page }) => {
  const item = `Bạc xỉu ${secret(1)}`
  const order = (lines: number) => ({
    order: {
      id: 'o-1',
      branchId: 'b-1',
      number: 7n,
      ticket: 7,
      paymentStatus: PaymentStatus.UNPAID,
      fulfillmentStatus: LineStatus.CREATED,
      totalVnd: 29_000n * BigInt(lines),
      version: BigInt(lines),
      lines: Array.from({ length: lines }, (_, index) => ({
        id: `l-${String(index)}`,
        lineNo: index + 1,
        variantId: 'v-1',
        itemName: item,
        quantity: 1,
        amountVnd: 29_000n,
        status: LineStatus.CREATED,
        version: 1n,
      })),
    },
  })
  const variants = [{ variantId: 'v-1', name: '', priceVnd: 29_000n }]
  for (const held of [
    await holdRpc(page, AuthService.method.getCurrentUser, identity(Object.values(P))),
    await holdRpc(page, BranchService.method.listBranches, { branches: [branch(1)] }),
    await holdRpc(page, ShiftService.method.getCurrentShift, {
      shift: { id: 's-1', branchId: 'b-1', participantIds: ['u-1'], openedAt: at },
    }),
    await holdRpc(page, MenuService.method.getBranchMenu, {
      menu: { branchId: 'b-1', categories: [{ categoryId: 'c-1', name: 'Cà phê', items: [{ itemId: 'i-1', name: item, variants }] }] },
    }),
    await holdRpc(page, OrderService.method.getOrder, order(1)),
  ]) {
    held.release()
  }
  const lines = await holdCalls(page, OrderService.method.addOrderLine)
  await holdSignInRedirect(page)
  await page.goto('/pos/E2E-1?order=o-1')
  await expect(page.getByRole('list', { name: 'Các món trong đơn' })).toContainText(item)
  await page.getByRole('button', { name: item }).click()
  await page
    .getByRole('dialog', { name: item })
    .getByRole('button', { name: /^Thêm 1 ×/ })
    .click()
  // A command is never cancelled: its answer does reach the application.
  const added = await call(lines, 0)
  const changes = await follow(page, secret(1))

  // The sign-in page's code is slow: the counter's frame is still there while the user leaves.
  let open = (): void => undefined
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  await page.route(/\/chunk-[\w-]+\.js$/, async (route) => {
    await opened
    await route.continue()
  })
  await page.evaluate(() => {
    const tab = new BroadcastChannel('vietstar.session')
    tab.postMessage({ type: 'signed-out' })
    tab.close()
  })
  await expect.poll(changes).toEqual(['shown', 'gone'])
  await expect(page).toHaveURL(/\/pos\/E2E-1/)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const taken = page.waitForResponse('**/AddOrderLine')
  expect(await added.answer(order(2))).toBe(true)
  await taken
  await drawn(page)
  expect(await changes()).toEqual(['shown', 'gone'])
  open()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Đăng nhập')
  expect(await changes()).toEqual(['shown', 'gone'])
})
