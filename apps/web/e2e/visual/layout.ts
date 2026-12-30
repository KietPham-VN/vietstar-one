import { expect, type Locator, type Page } from '@playwright/test'

/** How far outside its container something may reach: the rounding of fractions of a pixel. */
const SLACK = 1

interface LayoutTools {
  nameOf: (element: Element) => string
  seen: (element: Element) => boolean
  scrolls: (element: Element) => boolean
  offScreen: (element: Element, box: DOMRect) => boolean
}

declare global {
  interface Window {
    layoutTools: LayoutTools
  }
}

// The functions down to `tableProblems` run in the page: they share only `window.layoutTools`.

function installTools(slack: number): void {
  // NG-ZORRO's row of tabs moves by swiping and with the arrow keys, without a scrollbar.
  const scrolls = (element: Element) =>
    element.scrollWidth > element.clientWidth &&
    (['auto', 'scroll'].includes(getComputedStyle(element).overflowX) || element.matches('.ant-tabs-nav-wrap'))
  const inScrollArea = (element: Element): boolean => {
    const parent = element.parentElement
    return parent !== null && (scrolls(parent) || inScrollArea(parent))
  }
  window.layoutTools = {
    nameOf: (element) => {
      const text = (element.getAttribute('aria-label') ?? element.textContent).trim().replace(/\s+/g, ' ')
      return `<${element.tagName.toLowerCase()}> "${text.slice(0, 40)}"`
    },
    // Not hidden from sight on purpose (sr-only) and drawn at all.
    seen: (element) => {
      const { width, height } = element.getBoundingClientRect()
      return width > 1 && height > 1 && element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    },
    scrolls,
    offScreen: (element, { left, right }) =>
      !inScrollArea(element) && (left < -slack || right > document.documentElement.clientWidth + slack),
  }
}

/** Text that is cut off, runs out of its control or leaves the screen, in words. */
function textProblems(root: Element, slack: number): string[] {
  const { nameOf, seen, scrolls, offScreen } = window.layoutTools
  /** The nearest container that hides what does not fit, unless a scroll area comes first. */
  const clipOf = (element: Element | null): DOMRect | undefined => {
    if (!element || scrolls(element)) return undefined
    return ['hidden', 'clip'].includes(getComputedStyle(element).overflowX)
      ? element.getBoundingClientRect()
      : clipOf(element.parentElement)
  }
  const outside = (box: DOMRect, container: DOMRect | undefined) =>
    container !== undefined && (box.left < container.left - slack || box.right > container.right + slack)
  const problemsOf = (text: Node, parent: Element): string[] => {
    const range = document.createRange()
    range.selectNodeContents(text)
    const box = range.getBoundingClientRect()
    const clip = clipOf(parent)
    // Letters may reach a little outside their line; half a line may not. A clamped note has its "Xem thêm" instead.
    const half = box.height / 2 / Math.max(1, range.getClientRects().length)
    const clamped = getComputedStyle(parent).webkitLineClamp !== 'none'
    const cutInHeight = clip !== undefined && !clamped && (box.top + half < clip.top || box.bottom - half > clip.bottom)
    const checks: [boolean, string][] = [
      [outside(box, clip), 'is cut off at the side'],
      [cutInHeight, 'is cut off above or below'],
      [outside(box, parent.closest('a, button, select, summary')?.getBoundingClientRect()), 'runs out of its control'],
      [offScreen(parent, box), 'is off the screen'],
    ]
    return checks.filter(([wrong]) => wrong).map(([, problem]) => `${nameOf(parent)} ${problem}`)
  }

  const problems: string[] = []
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const parent = texts.currentNode.parentElement
    if (!parent || !texts.currentNode.textContent?.trim() || !seen(parent) || parent.closest('option, script, style')) continue
    problems.push(...problemsOf(texts.currentNode, parent))
  }
  return problems
}

/** Controls that overlap, leave the screen or are smaller than `minimum` px, in words. */
function controlProblems(root: Element, { slack, minimum }: { slack: number; minimum: number }): string[] {
  const { nameOf, seen, offScreen } = window.layoutTools
  const controls = [...root.querySelectorAll('a[href], button, input, select, textarea, summary')].filter(seen)
  const overlap = (one: Element, other: Element) => {
    const [a, b] = [one.getBoundingClientRect(), other.getBoundingClientRect()]
    const across = Math.min(a.right, b.right) - Math.max(a.left, b.left)
    const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
    return across > slack && down > slack && !one.contains(other)
  }
  return controls.flatMap((control, index) => {
    const name = nameOf(control)
    // A checkbox is as large as the label around it.
    const { width, height } = (control.closest('label') ?? control).getBoundingClientRect()
    return [
      ...(offScreen(control, control.getBoundingClientRect()) ? [`${name} is off the screen`] : []),
      ...(Math.min(width, height) < minimum - 0.5 ? [`${name} is ${width.toFixed()} × ${height.toFixed()} px to touch`] : []),
      ...controls
        .slice(index + 1)
        .filter((other) => overlap(control, other))
        .map((other) => `${name} overlaps ${nameOf(other)}`),
    ]
  })
}

/** Tables wider than their frame that cannot be scrolled there, or not with the keyboard, and cells squeezed to hardly more than a word a line, in words. */
function tableProblems(root: Element, slack: number): string[] {
  const { seen, scrolls } = window.layoutTools
  const frameOf = (element: Element): Element =>
    element.parentElement && getComputedStyle(element).overflowX === 'visible' ? frameOf(element.parentElement) : element
  const squeezed = (cell: Element): boolean => {
    const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      const { parentElement: parent, textContent } = texts.currentNode
      const words = textContent?.trim().split(/\s+/).length ?? 0
      if (!parent || words < 3 || !seen(parent)) continue
      const range = document.createRange()
      range.selectNodeContents(texts.currentNode)
      const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size
      if (lines >= 3 && lines > words * 0.6) return true
    }
    return false
  }
  return [...root.querySelectorAll('table')].filter(seen).flatMap((table) => {
    const name = `the table "${table.caption?.textContent.trim() ?? ''}"`
    const frame = frameOf(table.parentElement ?? table)
    const more = table.getBoundingClientRect().width - frame.clientWidth
    const problems = [...table.querySelectorAll('td')]
      .filter(squeezed)
      .map((cell) => `${name} squeezes "${cell.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)}" to hardly a word a line`)
    if (more > slack && !scrolls(frame)) problems.push(`${name} is ${more.toFixed()} px wider than its frame and cannot be scrolled`)
    else if (more > slack && (frame as HTMLElement).tabIndex < 0) problems.push(`${name} cannot be scrolled with the keyboard`)
    return problems
  })
}

/** What is wrong with the tables in `region`, in words. */
export async function tableProblemsOf(region: Locator): Promise<string[]> {
  await region.page().evaluate(installTools, SLACK)
  return region.evaluate(tableProblems, SLACK)
}

/** Nothing inside `region` is cut off, overlaps, leaves the screen or, with `minimum`, is too small to touch. A picture is still compared after. */
export async function expectSoundLayout(region: Locator, name: string, minimum = 0): Promise<void> {
  const page = region.page()
  await page.evaluate(installTools, SLACK)
  const wider = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  const problems = [
    ...(await region.evaluate(textProblems, SLACK)),
    ...(await region.evaluate(tableProblems, SLACK)),
    ...(await region.evaluate(controlProblems, { slack: SLACK, minimum })),
  ]
  if (wider > 0) problems.unshift(`the page is ${String(wider)} px wider than the screen`)
  expect.soft([...new Set(problems)], `${name} has layout problems`).toEqual([])
}

/** `focus` moves the focus to `control`, which then shows an outline or a ring that it did not have before. */
export async function expectVisibleFocus(control: Locator, focus: () => Promise<void>): Promise<void> {
  const ring = () =>
    control.evaluate((element) => {
      const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(element)
      return `${outlineStyle === 'none' ? '0px' : outlineWidth} ${boxShadow}`
    })
  const atRest = await ring()
  await focus()
  await expect(control).toBeFocused()
  await expect.poll(ring, 'the focus is visible').not.toBe(atRest)
}

/** The middles of `parts` are on one line: side by side (`y`) or one below the other (`x`), within half a pixel. */
export async function expectInLine(axis: 'x' | 'y', parts: Record<string, Locator>): Promise<void> {
  const middles = await Promise.all(
    Object.entries(parts).map(async ([name, locator]) => {
      const box = await locator.boundingBox()
      expect(box, `${name} is drawn`).not.toBeNull()
      if (!box) return 0
      return axis === 'x' ? box.x + box.width / 2 : box.y + box.height / 2
    }),
  )
  const spread = Math.max(...middles) - Math.min(...middles)
  expect(spread, `${Object.keys(parts).join(', ')}: middles at ${middles.join(', ')}`).toBeLessThanOrEqual(0.5)
}

/** Runs `act`, and fails when any of `fixed` moved, changed its size or went away. */
export async function expectStill(page: Page, fixed: Record<string, Locator>, what: string, act: () => Promise<void>): Promise<void> {
  // On the page, not on the screen: a list that goes back to its top after "Sau" has not moved.
  const boxOf = (locator: Locator) =>
    locator.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x: x + window.scrollX, y: y + window.scrollY, width, height }
    })
  const boxes = async () =>
    Object.fromEntries(await Promise.all(Object.entries(fixed).map(async ([name, locator]) => [name, await boxOf(locator)] as const)))
  const before = await boxes()
  await act()
  // The next frame is drawn: a change that follows the action has its place now.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await boxes(), `${what}: nothing that stays moves`).toEqual(before)
}
