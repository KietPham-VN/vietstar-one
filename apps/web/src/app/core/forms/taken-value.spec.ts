import { signal } from '@angular/core'
import { Code, ConnectError } from '@connectrpc/connect'
import { describe, expect, it } from 'vitest'
import { TakenValue } from './taken-value'

function form(value: string) {
  const held = signal(value)
  const error = signal<unknown>(null)
  const command = {
    error,
    reset: () => {
      error.set(null)
    },
  }
  const taken = new TakenValue(held, 'Đã được dùng.')
  const answer = (sent: string, code?: Code) => {
    error.set(code === undefined ? null : new ConnectError('refused', code))
    taken.settle(command, sent)
  }
  return { held, error, taken, answer }
}

describe('TakenValue', () => {
  it('takes over the error of the value the form still holds, until it is changed', () => {
    const { held, error, taken, answer } = form('B5')
    answer('B5', Code.AlreadyExists)
    expect(taken.error()).toBe('Đã được dùng.')
    expect(error()).toBeNull()
    held.set('B6')
    expect(taken.error()).toBeUndefined()
  })

  it('leaves the error to the alert when another value was typed meanwhile', () => {
    const { error, taken, answer } = form('B6')
    answer('B5', Code.AlreadyExists)
    expect(taken.error()).toBeUndefined()
    expect(error()).not.toBeNull()
  })

  it('leaves other errors to the alert', () => {
    const { error, taken, answer } = form('B5')
    answer('B5', Code.Unavailable)
    expect(taken.error()).toBeUndefined()
    expect(error()).not.toBeNull()
  })

  it('is gone once the same value was accepted', () => {
    const { taken, answer } = form('B5')
    answer('B5', Code.AlreadyExists)
    answer('B5')
    expect(taken.error()).toBeUndefined()
  })
})
