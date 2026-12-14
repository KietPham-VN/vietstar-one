import dns, { type LookupAddress, type LookupOptions } from 'node:dns'

/**
 * Applies Chromium-style `MAP <host> <address>` rules (E2E_HOST_RESOLVER_RULES)
 * to Node's resolver in the test process as well: Playwright's API requests
 * (`page.request`) do not go through the browser and its --host-resolver-rules.
 * Only the named test hosts are affected; no host setting changes.
 */
export function applyHostRules(rules: string | undefined): void {
  const map = new Map<string, string>()
  for (const rule of (rules ?? '').split(',')) {
    const [verb, host, address] = rule.trim().split(/\s+/)
    if (verb?.toUpperCase() === 'MAP' && host && address) map.set(host.toLowerCase(), address)
  }
  if (map.size === 0) return
  const original = dns.promises.lookup.bind(dns.promises) as (hostname: string, options?: LookupOptions) => Promise<unknown>
  const lookup = (hostname: string, options?: LookupOptions): Promise<unknown> => {
    const address = map.get(hostname.toLowerCase())
    if (address === undefined) return original(hostname, options)
    const family = address.includes(':') ? 6 : 4
    if (options?.family && options.family !== family) {
      return Promise.reject(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }))
    }
    const result: LookupAddress = { address, family }
    return Promise.resolve(options?.all ? [result] : result)
  }
  Object.defineProperty(dns.promises, 'lookup', { value: lookup, configurable: true, writable: true })
}
