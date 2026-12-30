import { create } from '@bufbuild/protobuf'
import { BranchMenuItemSchema, BranchMenuModifierGroupSchema } from '@vietstar/api-client/operations/menu'
import { LineStatus, type Order, OrderLineModifierSchema, OrderSchema, PaymentStatus } from '@vietstar/api-client/operations/orders'
import { describe, expect, it } from 'vitest'
import { initialSize } from './add-item-dialog'
import { digitsValue, expectedChange, pressKey, quickAmounts } from './cash'
import { choiceProblem, choiceRule, previewUnitPrice, toggleModifier } from './modifier-choice'
import { matches, newerOrder, orderAtBranch } from './order-screen'
import { applyOrder, freshBoard, mergeBoard, waitingMinutes } from './prep-board'

describe('cash at the counter', () => {
  it('builds an amount from the number pad without leading zeros or overflow', () => {
    let digits = ''
    for (const key of ['0', '1', '000', '00']) digits = pressKey(digits, key)
    expect(digits).toBe('100000')
    expect(pressKey(digits, 'back')).toBe('10000')
    expect(pressKey('', 'back')).toBe('')
    expect(pressKey('12345678901', '1')).toBe('12345678901')
    expect(digitsValue('')).toBeNull()
    expect(digitsValue('500000')).toBe(500_000n)
  })

  it('offers round amounts above the total and the change to expect', () => {
    expect(quickAmounts(58_000n)).toEqual([60_000n, 100_000n, 200_000n])
    expect(quickAmounts(100_000n)).toEqual([200_000n, 500_000n])
    expect(expectedChange(58_000n, 100_000n)).toBe(42_000n)
    expect(expectedChange(58_000n, 58_000n)).toBe(0n)
    expect(expectedChange(58_000n, 50_000n)).toBeNull()
    expect(expectedChange(58_000n, null)).toBeNull()
  })
})

describe('add-item defaults', () => {
  const item = (...names: string[]) =>
    create(BranchMenuItemSchema, {
      itemId: 'i',
      name: 'Cà phê sữa đá',
      variants: names.map((name, i) => ({ variantId: `v${i}`, name, priceVnd: 29_000n })),
    })

  it('chooses a size only when it is unambiguous', () => {
    expect(initialSize(item(''), undefined)).toBe('v0')
    expect(initialSize(item('M', 'L'), undefined)).toBeUndefined()
    expect(initialSize(item('M', 'L'), 'v1')).toBe('v1')
    expect(initialSize(item('M', 'L'), 'gone')).toBeUndefined()
  })

  it('finds items by any word, ignoring case and diacritics', () => {
    expect(matches('Cà phê sữa đá', 'ca phe')).toBe(true)
    expect(matches('Cà phê sữa đá', 'SUA DA')).toBe(true)
    expect(matches('Cà phê sữa đá', 'trà')).toBe(false)
    expect(matches('Trà đào', '')).toBe(true)
  })
})

describe('modifier choice', () => {
  const group = (groupId: string, minSelected: number, maxSelected: number, ...prices: bigint[]) =>
    create(BranchMenuModifierGroupSchema, {
      groupId,
      name: groupId,
      minSelected,
      maxSelected,
      modifiers: prices.map((priceVnd, i) => ({ modifierId: `${groupId}-${i}`, name: `${groupId} ${i}`, priceVnd })),
    })
  const sugar = group('sugar', 1, 1, 0n, 0n)
  const topping = group('topping', 0, 2, 5_000n, 6_000n, 7_000n)

  it('states the limits of each group', () => {
    expect(choiceRule({ minSelected: 0, maxSelected: 1 })).toBe('Không bắt buộc, chọn 1')
    expect(choiceRule({ minSelected: 0, maxSelected: 3 })).toBe('Không bắt buộc, tối đa 3')
    expect(choiceRule({ minSelected: 2, maxSelected: 2 })).toBe('Bắt buộc, chọn 2')
    expect(choiceRule({ minSelected: 1, maxSelected: 3 })).toBe('Chọn từ 1 đến 3')
  })

  it('replaces the choice of a group of one and keeps a group of several within its maximum', () => {
    expect(toggleModifier(['topping-0'], sugar, 'sugar-0')).toEqual(['topping-0', 'sugar-0'])
    expect(toggleModifier(['sugar-0', 'topping-0'], sugar, 'sugar-1')).toEqual(['topping-0', 'sugar-1'])
    expect(toggleModifier(['sugar-1'], sugar, 'sugar-1')).toEqual(['sugar-1'])
    expect(toggleModifier(['topping-0'], topping, 'topping-1')).toEqual(['topping-0', 'topping-1'])
    expect(toggleModifier(['topping-0', 'topping-1'], topping, 'topping-2')).toEqual(['topping-0', 'topping-1'])
    expect(toggleModifier(['topping-0', 'topping-1'], topping, 'topping-0')).toEqual(['topping-1'])
  })

  it('names the first group below its minimum and previews the unit price in whole dong', () => {
    expect(choiceProblem([topping, sugar], [])).toBe('Chọn sugar: ít nhất 1.')
    expect(choiceProblem([topping, sugar], ['sugar-1'])).toBeUndefined()
    expect(previewUnitPrice(29_000n, [sugar, topping], ['sugar-0', 'topping-0', 'topping-2'])).toBe(41_000n)
    expect(previewUnitPrice(29_000n, [], ['gone'])).toBe(29_000n)
  })
})

describe('preparation board', () => {
  const order = (id: string, ticket: number, lines: [string, LineStatus, bigint][], payment = PaymentStatus.UNPAID): Order =>
    create(OrderSchema, {
      id,
      ticket,
      paymentStatus: payment,
      createdAt: { seconds: 1_000n },
      lines: lines.map(([lineId, status, version], i) => ({ id: lineId, lineNo: i + 1, itemName: 'Cà phê', quantity: 1, status, version })),
    })

  it('lists every line not yet served, oldest order first', () => {
    const board = freshBoard([
      order('o1', 1, [
        ['a', LineStatus.CREATED, 1n],
        ['b', LineStatus.SERVED, 4n],
      ]),
      order('o2', 2, [['c', LineStatus.PREPARED, 3n]]),
    ])
    expect(board.map((card) => card.lineId)).toEqual(['a', 'c'])
  })

  it('names every modifier the customer chose on the card, in the order of the line', () => {
    const coffee = order('o1', 1, [
      ['a', LineStatus.CREATED, 1n],
      ['b', LineStatus.CREATED, 1n],
    ])
    coffee.lines[0]?.modifiers.push(
      create(OrderLineModifierSchema, { modifierId: 'm-3', name: 'Ít đường' }),
      create(OrderLineModifierSchema, { modifierId: 'm-1', name: 'Trân châu' }),
    )
    const board = freshBoard([coffee])
    expect(board.map((card) => card.modifiers)).toEqual(['Ít đường, Trân châu', ''])
    // They stay through this screen's own action, whose answer changes the status in place.
    expect(applyOrder(board, order('o1', 1, [['a', LineStatus.PREPARING, 2n]]))[0]?.modifiers).toBe('Ít đường, Trân châu')
  })

  it('keeps cards in place, marks changes made elsewhere and appends new lines', () => {
    const current = freshBoard([order('o1', 1, [['a', LineStatus.CREATED, 1n]]), order('o2', 2, [['b', LineStatus.CREATED, 1n]])])
    const next = mergeBoard(
      current,
      [order('o2', 2, [['b', LineStatus.PREPARING, 2n]]), order('o3', 3, [['c', LineStatus.CREATED, 1n]])],
      new Map(),
    )
    expect(next.map((card) => [card.lineId, card.changedElsewhere])).toEqual([
      ['a', true],
      ['b', true],
      ['c', false],
    ])
    expect(next[1]?.status).toBe(LineStatus.CREATED)
  })

  it('does not mark what this screen did itself', () => {
    const current = applyOrder(
      freshBoard([order('o1', 1, [['a', LineStatus.CREATED, 1n]])]),
      order('o1', 1, [['a', LineStatus.PREPARING, 2n]], PaymentStatus.PAID),
    )
    expect(current[0]).toMatchObject({ status: LineStatus.PREPARING, version: 2n, payment: PaymentStatus.PAID, changedElsewhere: false })
    const next = mergeBoard(current, [order('o1', 1, [['a', LineStatus.PREPARING, 2n]], PaymentStatus.PAID)], new Map([['a', 2n]]))
    expect(next[0]?.changedElsewhere).toBe(false)
  })

  it('marks a card whose line left the list unless it already shows the line served', () => {
    // Prepared here (own version 2), then served by someone else: the paid order leaves ListActiveOrders.
    const prepared = applyOrder(
      freshBoard([order('o1', 1, [['a', LineStatus.CREATED, 1n]], PaymentStatus.PAID)]),
      order('o1', 1, [['a', LineStatus.PREPARED, 2n]], PaymentStatus.PAID),
    )
    expect(mergeBoard(prepared, [], new Map([['a', 2n]]))[0]?.changedElsewhere).toBe(true)
    // Served here: the card already says so.
    const served = applyOrder(prepared, order('o1', 1, [['a', LineStatus.SERVED, 3n]], PaymentStatus.PAID))
    expect(mergeBoard(served, [], new Map([['a', 3n]]))[0]?.changedElsewhere).toBe(false)
  })

  it('ignores a poll answered after an action of this screen but sent before it', () => {
    const started = applyOrder(
      freshBoard([order('o1', 1, [['a', LineStatus.CREATED, 1n]])]),
      order('o1', 1, [['a', LineStatus.PREPARING, 2n]]),
    )
    const next = mergeBoard(started, [order('o1', 1, [['a', LineStatus.CREATED, 1n]])], new Map([['a', 2n]]))
    expect(next[0]).toMatchObject({ status: LineStatus.PREPARING, version: 2n, changedElsewhere: false })
    // A later change elsewhere (version above this screen's own) is still marked.
    expect(mergeBoard(started, [order('o1', 1, [['a', LineStatus.PREPARED, 3n]])], new Map([['a', 2n]]))[0]?.changedElsewhere).toBe(true)
  })

  it('shows an order only at its own branch', () => {
    const atA = create(OrderSchema, { id: 'o1', branchId: 'branch-a', version: 2n })
    expect(orderAtBranch(atA, undefined, 'o1', 'branch-a')).toBe(atA)
    expect(orderAtBranch(undefined, atA, 'o1', 'branch-b')).toBeUndefined()
  })

  it('never lets an older answer about the order replace a newer one', () => {
    const empty = create(OrderSchema, { id: 'o1', version: 1n })
    const withLine = create(OrderSchema, { id: 'o1', version: 2n, totalVnd: 58_000n })
    expect(newerOrder(withLine, empty, 'o1')).toBe(withLine)
    expect(newerOrder(empty, withLine, 'o1')).toBe(withLine)
    expect(newerOrder(withLine, undefined, 'o2')).toBeUndefined()
  })

  it('counts whole minutes of waiting from the order', () => {
    expect(waitingMinutes({ seconds: 1_000n } as never, 1_000_000 + 125_000)).toBe(2)
    expect(waitingMinutes(undefined, 0)).toBe(0)
  })
})
