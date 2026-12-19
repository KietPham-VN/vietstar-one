import { describe, expect, it } from 'vitest'
import { describeUserAgent } from './user-agent'

describe('describeUserAgent', () => {
  it('names the browser and the operating system', () => {
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      ),
    ).toEqual({ browser: 'Edge 131', os: 'Windows' })
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      ),
    ).toEqual({ browser: 'Chrome 131', os: 'Android' })
    expect(describeUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')).toEqual({
      browser: 'Firefox 133',
      os: 'Linux',
    })
    expect(
      describeUserAgent(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      ),
    ).toEqual({ browser: 'Safari 18', os: 'iOS' })
    expect(
      describeUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
      ),
    ).toEqual({ browser: 'Safari 18', os: 'macOS' })
  })

  it('needs a Safari token after the version to call it Safari', () => {
    expect(describeUserAgent('Safari/604.1 Version/18.1')).toEqual({ browser: 'Safari 604', os: '' })
    expect(describeUserAgent('curl/8.10.1')).toEqual({ browser: 'curl 8', os: '' })
  })

  it('falls back to the first token, or nothing', () => {
    expect(describeUserAgent('Something (Windows)')).toEqual({ browser: 'Something', os: 'Windows' })
    expect(describeUserAgent('unknown thing')).toBeNull()
    expect(describeUserAgent('')).toBeNull()
  })

  it('stays fast on a long value without a Safari token', () => {
    expect(describeUserAgent(`Version/1 ${'x'.repeat(100_000)}`)).toEqual({ browser: 'Version 1', os: '' })
  })
})
