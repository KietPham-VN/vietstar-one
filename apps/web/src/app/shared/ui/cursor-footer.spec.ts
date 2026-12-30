import { Component, provideZonelessChangeDetection, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Pager } from '../../core/query/cursor-pages'
import { CursorFooter } from './cursor-footer'

const pending = signal(false)
const next = signal(false)
const previous = signal(false)

@Component({
  imports: [CursorFooter],
  template: `<vs-cursor-footer [pages]="pages" [rowCount]="rows()" [pageSize]="25" [sizable]="sizable()" />`,
})
class List {
  readonly rows = signal(3)
  readonly sizable = signal(true)
  readonly pages: Pager = {
    isPending: pending,
    hasNext: next,
    hasPrevious: previous,
    busy: signal(false),
    pageIndex: signal(0),
    nextError: signal(undefined),
    next: () => Promise.resolve(),
    previous: () => undefined,
  }
}

describe('vs-cursor-footer', () => {
  beforeEach(() => {
    for (const state of [pending, next, previous]) state.set(false)
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] })
  })

  async function open(rows: number) {
    const fixture = TestBed.createComponent(List)
    fixture.componentInstance.rows.set(rows)
    await fixture.whenStable()
    const list = fixture.componentInstance
    const footer = async () => {
      await fixture.whenStable()
      return (fixture.nativeElement as HTMLElement).querySelector('nav') !== null
    }
    return { list, footer }
  }

  it('is not there for a list that fits one page', async () => {
    const { footer } = await open(3)
    expect(await footer()).toBe(false)
  })

  it('is there with a page before or after', async () => {
    const { footer } = await open(3)
    next.set(true)
    expect(await footer()).toBe(true)
    next.set(false)
    previous.set(true)
    expect(await footer()).toBe(true)
    previous.set(false)
    expect(await footer()).toBe(false)
  })

  it('stays when a larger page size shows everything, so that it can be made smaller again', async () => {
    next.set(true)
    const { list, footer } = await open(25)
    expect(await footer()).toBe(true)
    pending.set(true)
    next.set(false)
    expect(await footer()).toBe(true)
    list.rows.set(32)
    pending.set(false)
    expect(await footer()).toBe(true)
    // Another filter leaves a few rows: nothing to divide into pages.
    list.rows.set(10)
    expect(await footer()).toBe(false)
  })

  it('goes with the last page where the page size cannot be changed', async () => {
    next.set(true)
    const { list, footer } = await open(25)
    list.sizable.set(false)
    expect(await footer()).toBe(true)
    next.set(false)
    expect(await footer()).toBe(false)
  })
})
