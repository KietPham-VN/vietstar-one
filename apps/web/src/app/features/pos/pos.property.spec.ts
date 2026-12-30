import { create } from '@bufbuild/protobuf'
import { BranchMenuModifierGroupSchema } from '@vietstar/api-client/operations/menu'
import { LineStatus, OrderSchema } from '@vietstar/api-client/operations/orders'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { holds } from '../../../testing/properties'
import { digitsValue, expectedChange, MAX_DIGITS, pressKey, quickAmounts } from './cash'
import { choiceProblem, previewUnitPrice, toggleModifier } from './modifier-choice'
import { applyOrder, freshBoard, mergeBoard } from './prep-board'

describe('cash at the counter', () => {
  const total = fc.bigInt({ min: 0n, max: 10n ** 11n })
  // What a table usually pays, where the offered amounts differ in length.
  const bill = fc.bigInt({ min: 0n, max: 2_000_000n })

  it('offers up to three round amounts above the total, smallest first, and none only for a total that is round itself', async () => {
    await holds(
      fc.property(
        fc.oneof(
          total,
          bill,
          bill.map((amount) => amount - (amount % 100_000n)),
        ),
        (due) => {
          const offered = quickAmounts(due)
          expect(offered.length).toBeLessThanOrEqual(3)
          expect(offered.length === 0).toBe(due % 1_000_000n === 0n)
          // The nearest one is among them: a customer who pays 58.000 hands over 60.000.
          if (due % 10_000n !== 0n) expect(offered[0]).toBe(due - (due % 10_000n) + 10_000n)
          for (const [index, amount] of offered.entries()) {
            expect(amount % 10_000n).toBe(0n)
            expect(amount).toBeGreaterThan(offered[index - 1] ?? due)
            expect(due + (expectedChange(due, amount) ?? -1n)).toBe(amount)
          }
        },
      ),
    )
  })

  it('never shows change for less than the total', async () => {
    await holds(
      fc.property(total, total, (due, received) => {
        const change = expectedChange(due, received)
        expect(change === null).toBe(received < due)
        if (change !== null) expect(change + due).toBe(received)
      }),
    )
  })

  it('the pad always holds a number it can show, and a digit is undone by one step back', async () => {
    const key = fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '000', 'back')
    await holds(
      fc.property(fc.array(key, { maxLength: 30 }), fc.integer({ min: 1, max: 9 }), (keys, digit) => {
        const digits = keys.reduce(pressKey, '')
        expect(digits).toMatch(/^(?:0|[1-9]\d*)?$/)
        expect(digits.length).toBeLessThanOrEqual(MAX_DIGITS)
        expect(digitsValue(digits)).toBe(digits === '' ? null : BigInt(digits))
        if (digits !== '0' && digits.length < MAX_DIGITS) expect(pressKey(pressKey(digits, String(digit)), 'back')).toBe(digits)
      }),
    )
  })
})

describe('modifier choice', () => {
  // The groups of an item as the menu allows them: 0 <= minimum <= maximum, 1 <= maximum <= the group's size.
  const group = fc.integer({ min: 1, max: 5 }).chain((size) =>
    fc.record({
      prices: fc.array(fc.bigInt({ min: 0n, max: 200_000n }), { minLength: size, maxLength: size }),
      limits: fc.integer({ min: 1, max: size }).chain((max) => fc.tuple(fc.integer({ min: 0, max }), fc.constant(max))),
    }),
  )
  const item = fc.array(group, { minLength: 1, maxLength: 4 }).map((groups) =>
    groups.map(({ prices, limits: [minSelected, maxSelected] }, g) =>
      create(BranchMenuModifierGroupSchema, {
        groupId: `g${g}`,
        name: `g${g}`,
        minSelected,
        maxSelected,
        modifiers: prices.map((priceVnd, m) => ({ modifierId: `g${g}-${m}`, name: `g${g}-${m}`, priceVnd })),
      }),
    ),
  )
  const taps = fc.array(fc.tuple(fc.nat(), fc.nat()), { maxLength: 30 })

  it('no order of taps breaks a maximum, chooses twice or loses another group’s choice', async () => {
    await holds(
      fc.property(item, taps, fc.bigInt({ min: 0n, max: 500_000n }), (groups, tapped, sizePrice) => {
        let chosen: string[] = []
        for (const [g, m] of tapped) {
          const at = groups[g % groups.length]
          const modifier = at?.modifiers[m % at.modifiers.length]
          if (!at || !modifier) throw new Error('empty group')
          const others = chosen.filter((id) => !id.startsWith(`${at.groupId}-`))
          const mine = chosen.filter((id) => id.startsWith(`${at.groupId}-`))
          const free = at.maxSelected === 1 || mine.length < at.maxSelected
          chosen = toggleModifier(chosen, at, modifier.modifierId)
          if (free && !mine.includes(modifier.modifierId)) expect(chosen).toContain(modifier.modifierId)
          expect(chosen.filter((id) => !id.startsWith(`${at.groupId}-`))).toEqual(others)
        }
        expect(new Set(chosen).size).toBe(chosen.length)
        const counts = groups.map((at) => chosen.filter((id) => id.startsWith(`${at.groupId}-`)).length)
        for (const [index, at] of groups.entries()) expect(counts[index]).toBeLessThanOrEqual(at.maxSelected)
        expect(choiceProblem(groups, chosen) === undefined).toBe(groups.every((at, index) => (counts[index] ?? 0) >= at.minSelected))
        const priced = groups.flatMap((at) => at.modifiers).filter((modifier) => chosen.includes(modifier.modifierId))
        expect(previewUnitPrice(sizePrice, groups, chosen)).toBe(priced.reduce((sum, { priceVnd }) => sum + priceVnd, sizePrice))
      }),
    )
  })
})

describe('preparation board', () => {
  interface Line {
    id: string
    status: LineStatus
    version: bigint
  }
  const NEXT: Readonly<Partial<Record<LineStatus, LineStatus>>> = {
    [LineStatus.CREATED]: LineStatus.PREPARING,
    [LineStatus.PREPARING]: LineStatus.PREPARED,
    [LineStatus.PREPARED]: LineStatus.SERVED,
  }
  // One line per order keeps the model small; the server lists the orders with a line still to serve.
  const orderOf = (line: Line) => create(OrderSchema, { id: `o-${line.id}`, lines: [{ ...line, lineNo: 1 }] })
  const listed = (lines: readonly Line[]) => lines.filter((line) => line.status !== LineStatus.SERVED).map(orderOf)
  const step = fc.record({
    what: fc.constantFrom('order', 'mine', 'theirs', 'poll', 'late poll' as const),
    which: fc.nat(),
  })

  it('cards never move, and exactly those another employee changed are marked', async () => {
    await holds(
      fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
        let server: Line[] = []
        let sent = server
        let board = freshBoard([])
        const own = new Map<string, bigint>()
        const touched = new Set<string>()
        const advance = (line: Line): Line => {
          const next = { ...line, status: NEXT[line.status] ?? line.status, version: line.version + 1n }
          server = server.map((each) => (each.id === line.id ? next : each))
          return next
        }
        const poll = (lines: readonly Line[]) => {
          const before = board.map((card) => card.lineId)
          board = mergeBoard(board, listed(lines), own)
          expect(board.map((card) => card.lineId).slice(0, before.length)).toEqual(before)
          expect(new Set(board.map((card) => card.lineId)).size).toBe(board.length)
        }
        for (const { what, which } of steps) {
          const open = server.filter((line) => line.status !== LineStatus.SERVED)
          const line = open[which % (open.length || 1)]
          if (what === 'order') server = [...server, { id: `l${server.length}`, status: LineStatus.CREATED, version: 1n }]
          else if (what === 'poll') {
            poll(server)
            sent = server
          } else if (what === 'late poll') {
            // Asked before this screen's last action and answered after it: it must not look like someone else's change.
            if (touched.size === 0) poll(sent)
          } else if (line && what === 'theirs' && board.some((card) => card.lineId === line.id)) {
            advance(line)
            touched.add(line.id)
            poll(server)
            sent = server
          } else if (line && what === 'mine' && !touched.has(line.id) && board.some((card) => card.lineId === line.id)) {
            const next = advance(line)
            own.set(line.id, next.version)
            board = applyOrder(board, orderOf(next))
          }
        }
        poll(server)
        expect(new Set(board.filter((card) => card.changedElsewhere).map((card) => card.lineId))).toEqual(touched)
      }),
    )
  })
})
