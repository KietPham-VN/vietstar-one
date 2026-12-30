import { describe, expect, it, vi } from 'vitest'
import { contentSecurityPolicy } from './csp'
import { telemetryTag, withTelemetryTag } from './telemetry-tag'

const NAME = 'VIETSTAR_BROWSER_TELEMETRY_SAMPLE'
const PAGE = '<html><head><title>x</title></head><body></body></html>'

describe('the telemetry tag', () => {
  it.each([undefined, '', '0'])('is left out for the setting %s, and the page stays as it is', (sample) => {
    expect(telemetryTag({ [NAME]: sample, VIETSTAR_RELEASE: 'sha-1' })).toBe('')
    expect(withTelemetryTag(PAGE, '')).toBe(PAGE)
  })

  it('names the share and the release at the end of the head, and needs no change of the policy', () => {
    const page = withTelemetryTag(PAGE, telemetryTag({ [NAME]: '0.25', VIETSTAR_RELEASE: 'sha-1a2b3c4' }))
    expect(page).toBe('<html><head><title>x</title><meta name="vietstar-telemetry" content="0.25;sha-1a2b3c4"></head><body></body></html>')
    expect(contentSecurityPolicy(page)).toBe(contentSecurityPolicy(PAGE))
  })

  it('repeats no release that could break out of the tag', () => {
    expect(telemetryTag({ [NAME]: '1', VIETSTAR_RELEASE: '"><script>' })).toContain('content="1;unknown"')
    expect(telemetryTag({ [NAME]: '1' })).toContain('content="1;unknown"')
  })

  it.each(['0.1234567', '0.0000001', '1.0', '.5'])('passes on the share %s, whatever its digits', (sample) => {
    expect(telemetryTag({ [NAME]: sample, VIETSTAR_RELEASE: 'sha-1' })).toContain(`content="${sample};sha-1"`)
  })

  it.each(['1.5', '-1', 'yes', 'NaN', '1e-1', '0.1.2', '"><script>'])(
    'measures nothing for %s, says so and lets the site start',
    (sample) => {
      const warn = vi.spyOn(console, 'warn').mockReturnValue()
      expect(telemetryTag({ [NAME]: sample })).toBe('')
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(NAME))
      warn.mockRestore()
    },
  )
})
