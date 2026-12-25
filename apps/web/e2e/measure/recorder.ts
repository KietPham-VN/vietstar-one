import type { Page } from '@playwright/test'

/** One navigation or retry, in milliseconds from the click and in CSS pixels. */
export interface Measure {
  /** The first frame that looks different because of the click: a mark, a loader, another title. */
  readonly feedback: number
  /** The first frame in which the content (or, after a failure, the retry button) is there and no loader is. */
  readonly usable: number
  /** How far the title and the filters moved after they first showed: the sum for the one that moved most. */
  readonly moved: number
  /** How often one of them went away again after it first showed. */
  readonly gone: number
  /**
   * How much the page changed its height in the frame in which the content took the place of its placeholder; 0 when no
   * placeholder was drawn before it, since the frame before then shows the page that was left.
   */
  readonly jump: number
}

export interface Target {
  /** The title of the page the click leads to. */
  readonly title: string
  /** Shown once the content can be used. */
  readonly usable: string
  /** What stays in place from the moment the page shows. */
  readonly controls: readonly string[]
}

declare global {
  interface Window {
    /** Whether something `selector` matches can be seen. */
    anyVisible: (selector: string) => boolean
    /** What a person can notice of the page's state, in words. */
    look: () => string
    measured?: Promise<Measure>
  }
}

const LOADERS = 'vs-loading-frame, vs-loading-state, .vs-skeleton, .ant-btn-loading'

/** Runs in the page, before `record`. */
function installEyes(loaders: string): void {
  const visible = (element: Element) =>
    element.checkVisibility({ visibilityProperty: true }) &&
    element.getBoundingClientRect().width > 1 &&
    Number(getComputedStyle(element).opacity) > 0.05
  window.anyVisible = (selector) => [...document.querySelectorAll(selector)].some(visible)
  window.look = () =>
    JSON.stringify([
      document.querySelector('main h1')?.textContent,
      window.anyVisible('.vs-route-line'),
      document.querySelector('a[data-pending]')?.textContent,
      document.querySelector('nav a[aria-current="page"]')?.textContent,
      window.anyVisible(loaders),
      window.anyVisible('main [role="alert"], main [aria-busy="true"]'),
      [...document.querySelectorAll('main [role="status"]')].filter(visible).map((status) => status.textContent),
    ])
}

/** Runs in the page: records every frame from the next click or choice until the content is usable and stood for 300 ms. */
function recordFrames({ title, usable, controls, loaders }: Target & { loaders: string }): void {
  const seen = controls.map((selector) => ({ selector, at: undefined as DOMRect | undefined, moved: 0, gone: 0, there: false }))
  const follow = () => {
    for (const control of seen) {
      const box = document.querySelector(control.selector)?.getBoundingClientRect()
      if (box && control.at) control.moved += Math.abs(box.x - control.at.x) + Math.abs(box.y - control.at.y)
      if (!box && control.there) control.gone++
      control.there = !!box
      control.at = box ?? control.at
    }
  }
  const height = () => document.querySelector('main')?.scrollHeight ?? 0

  window.measured = new Promise((resolve) => {
    const start = (event: Event) => {
      const before = window.look()
      let feedback = 0
      let ready = 0
      let jump = 0
      let last: number | undefined
      const frame = () => {
        const now = performance.now() - event.timeStamp
        const arrived = document.querySelector('main h1')?.textContent.trim() === title
        if (arrived) follow()
        if (!feedback && window.look() !== before) feedback = now
        if (!ready && arrived && window.anyVisible(usable) && !window.anyVisible(loaders)) {
          ready = now
          feedback ||= now
          jump = last === undefined ? 0 : Math.abs(height() - last)
        }
        if (arrived) last = height()
        if (ready && now > ready + 300) {
          resolve({
            feedback,
            usable: ready,
            jump,
            moved: Math.max(...seen.map(({ moved }) => moved)),
            gone: Math.max(...seen.map(({ gone }) => gone)),
          })
        } else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }
    const once = new AbortController()
    for (const type of ['click', 'change']) {
      document.addEventListener(
        type,
        (event) => {
          once.abort()
          start(event)
        },
        { capture: true, signal: once.signal },
      )
    }
  })
}

/** Measures what follows `act`, a click or a choice; `answers` lets the held answers through meanwhile. */
export async function measure(page: Page, target: Target, act: () => Promise<unknown>, answers: Promise<void>): Promise<Measure> {
  await page.evaluate(installEyes, LOADERS)
  const { title, usable, controls } = target
  await page.evaluate(recordFrames, { title, usable, controls, loaders: LOADERS })
  await act()
  await answers
  const measured = await page.evaluate(() => window.measured)
  if (!measured) throw new Error('nothing was measured')
  return measured
}
