import { Code, ConnectError } from '@connectrpc/connect'
import { describe, expect, it } from 'vitest'
import { errorMessage, shouldRetry } from './errors'

const UNEXPECTED = 'Đã xảy ra lỗi không mong muốn. Vui lòng thử lại.'
/** What the transport makes of the browser's rejected `fetch`: the code Unknown, with the browser's error as its cause. */
const unanswered = () => ConnectError.from(new TypeError('Failed to fetch'))

describe('a request that got no answer', () => {
  it('names the connection and is retried like an unavailable server', () => {
    expect(unanswered().code).toBe(Code.Unknown)
    expect(errorMessage(unanswered())).toBe('Không thể kết nối đến máy chủ. Vui lòng kiểm tra mạng rồi thử lại.')
    expect([0, 1, 2].map((failures) => shouldRetry(failures, unanswered()))).toEqual([true, true, false])
  })

  it.each([
    ['an unknown error the server answered', new ConnectError('boom', Code.Unknown)],
    ['an internal error', new ConnectError('boom', Code.Internal)],
    ['a mistake in the application', new TypeError('x is not a function')],
  ])('is not %s', (_, error) => {
    expect(errorMessage(error)).toBe(UNEXPECTED)
    expect(shouldRetry(0, error)).toBe(false)
  })

  it('leaves the message of an unavailable server as it is', () => {
    const error = new ConnectError('down', Code.Unavailable)
    expect(errorMessage(error)).toBe('Không thể kết nối đến máy chủ. Vui lòng thử lại sau.')
    expect(shouldRetry(0, error)).toBe(true)
  })
})
