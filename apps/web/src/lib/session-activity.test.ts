import { describe, expect, it, vi } from 'vite-plus/test'
import { lastSessionActivity, listenForSessionActivity, recordSessionActivity } from './session-activity'

describe('session activity', () => {
  it('keeps the latest activity and shares it through localStorage', () => {
    expect(lastSessionActivity()).toBeUndefined()
    recordSessionActivity(2_000)
    recordSessionActivity(1_000)
    expect(lastSessionActivity()).toBe(2_000)
    expect(localStorage.getItem('vietstar.session.activity')).toBe('2000')
  })

  it('reads activity recorded by another tab', () => {
    recordSessionActivity(2_000)
    localStorage.setItem('vietstar.session.activity', '5000')
    expect(lastSessionActivity()).toBe(5_000)
  })

  it('tells listeners about activity in this tab and in others', () => {
    const listener = vi.fn()
    const stop = listenForSessionActivity(listener)

    recordSessionActivity(1_000)
    expect(listener).toHaveBeenCalledTimes(1)
    // Not newer: nothing changed.
    recordSessionActivity(500)
    expect(listener).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new StorageEvent('storage', { key: 'vietstar.session.activity', newValue: '9000' }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'vietstar.theme', newValue: 'dark' }))
    expect(listener).toHaveBeenCalledTimes(2)

    stop()
    recordSessionActivity(10_000)
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
