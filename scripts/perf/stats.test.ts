import { expect, test } from 'bun:test'
import { afterSetUp, cpuCounters, cpuDelta, mebibytes, percent, percentChange, percentile, summarize, usageLine, usageSummary } from './stats.ts'

test('percentile takes the nearest rank', () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  expect(percentile(values, 50)).toBe(5)
  expect(percentile(values, 95)).toBe(10)
  expect(percentile(values, 99)).toBe(10)
  expect(percentile([7], 50)).toBe(7)
  expect(percentile([], 50)).toBe(0)
})

test('summarize counts failures apart from the latencies', () => {
  const summary = summarize([30, 10, 20, 40], 1, 2000)
  expect(summary).toEqual({ requests: 5, errors: 1, perSecond: 2, p50: 20, p95: 40, p99: 40, max: 40 })
  expect(summarize([], 0, 0).perSecond).toBe(0)
})

test('mebibytes reads docker stats sizes', () => {
  expect(mebibytes('111.2MiB / 1GiB')).toBe(111.2)
  expect(mebibytes('1.5GiB / 2GiB')).toBe(1536)
  expect(mebibytes('536KiB / 16MiB')).toBe(0.5)
  expect(mebibytes('0B / 0B')).toBe(0)
})

// Lines of `stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'`. Podman's are from Podman 6.2.1,
// rootless, on CachyOS: a busy container limited to 64 MiB and half a CPU, and three of a running stack. The same
// container printed "292KiB / 64MiB" as MemUsageBytes: Podman's MemUsage is in decimal units.
const PODMAN = ['vietstar-candidate-bench-probe\t50.71%\t299kB / 67.11MB', 'vietstar-candidate-bench-keycloak\t2.78%\t606MB / 805.3MB', 'vietstar-candidate-bench-server-blue\t1.35%\t143.5MB / 1.074GB', 'vietstar-candidate-bench-app\t0.00%\t294.9kB / 16.78MB']
const DOCKER = ['vietstar-candidate-bench-server-blue\t1.35%\t143.5MiB / 1GiB', 'vietstar-candidate-bench-app\t0.00%\t536KiB / 16MiB', 'vietstar-candidate-bench-keycloak\t2.78%\t1.5GiB / 2GiB']

test('mebibytes reads podman stats sizes as decimal units', () => {
  expect(mebibytes('67.11MB')).toBe(64)
  expect(mebibytes('299kB / 67.11MB')).toBe(0.3)
  expect(mebibytes('1.074GB')).toBe(1024.2)
  expect(mebibytes('292KiB / 64MiB')).toBe(0.3)
})

test('an unknown size or percentage is unavailable, never zero', () => {
  for (const text of ['', '--', '-- / --', 'MiB', '12.5', '12.5 pages', '1.2XB']) expect(mebibytes(text)).toBeUndefined()
  for (const text of ['', '--', '12.5', 'NaN%']) expect(percent(text)).toBeUndefined()
  expect(percent('0.00%')).toBe(0)
  expect(percent('250.5%')).toBe(250.5)
})

test('a stats line of either engine gives the role, the CPU share and the memory in MiB', () => {
  const prefix = 'vietstar-candidate-bench'
  expect(PODMAN.map((line) => usageLine(line, prefix))).toEqual([
    ['probe', { cpuPercent: 50.71, memoryMiB: 0.3 }], ['keycloak', { cpuPercent: 2.78, memoryMiB: 577.9 }], ['server-blue', { cpuPercent: 1.35, memoryMiB: 136.9 }], ['app', { cpuPercent: 0, memoryMiB: 0.3 }],
  ])
  expect(DOCKER.map((line) => usageLine(line, prefix))).toEqual([
    ['server-blue', { cpuPercent: 1.35, memoryMiB: 143.5 }], ['app', { cpuPercent: 0, memoryMiB: 0.5 }], ['keycloak', { cpuPercent: 2.78, memoryMiB: 1536 }],
  ])
  // Another instance, the header of a table and an empty line are not this instance's containers.
  for (const line of ['vietstar-candidate-benchmark-app\t1%\t1MiB / 2MiB', 'vietstar-one-demo-app\t1%\t1MiB / 2MiB', 'NAME\tCPU %\tMEM USAGE / LIMIT', '']) expect(usageLine(line, prefix)).toBeUndefined()
  // A stopped container (Docker prints "--") and a field an engine leaves out stay in the report as unavailable.
  expect(usageLine('vietstar-candidate-bench-worker\t--\t-- / --', prefix)).toEqual(['worker', { cpuPercent: null, memoryMiB: null }])
  expect(usageLine('vietstar-candidate-bench-worker\t0.17%', prefix)).toEqual(['worker', { cpuPercent: 0.17, memoryMiB: null }])
  expect(usageLine('vietstar-candidate-bench-worker\t0.17%\t47.67MB / 201.3MB\r', prefix)).toEqual(['worker', { cpuPercent: 0.17, memoryMiB: 45.5 }])
})

test('the peak and mean of a reading skip the samples without it', () => {
  const samples = [{ cpuPercent: 10, memoryMiB: null }, { cpuPercent: null, memoryMiB: null }, { cpuPercent: 30, memoryMiB: null }]
  expect(usageSummary(samples)).toEqual({ peak: { cpuPercent: 30, memoryMiB: null }, mean: { cpuPercent: 20, memoryMiB: null } })
  expect(usageSummary([])).toEqual({ peak: { cpuPercent: null, memoryMiB: null }, mean: { cpuPercent: null, memoryMiB: null } })
  expect(usageSummary([{ cpuPercent: 1, memoryMiB: 10.04 }, { cpuPercent: 2, memoryMiB: 10.06 }], 2).mean).toEqual({ cpuPercent: 1.5, memoryMiB: 10.05 })
})

test('cpu counters and their difference', () => {
  const before = cpuCounters('usage_usec 1000000\nuser_usec 1\nnr_periods 10\nnr_throttled 2\nthrottled_usec 500000\n')
  const after = cpuCounters('usage_usec 3500000\nnr_periods 40\nnr_throttled 12\nthrottled_usec 2000000\n')
  expect(before).toEqual({ usageSeconds: 1, periods: 10, throttledPeriods: 2, throttledSeconds: 0.5 })
  expect(cpuDelta(before, after)).toEqual({ usageSeconds: 2.5, periods: 30, throttledPeriods: 10, throttledSeconds: 1.5 })
})

test('cpu counters that could not be read are unavailable, never zero', () => {
  // The file of a container under rootless Podman 6.2.1 with a CPU limit (cgroup v2, the CPU controller delegated).
  const podman = 'usage_usec 1642861\nuser_usec 1635309\nsystem_usec 7551\nnice_usec 0\ncore_sched.force_idle_usec 0\nnr_periods 33\nnr_throttled 32\nthrottled_usec 765145\nnr_bursts 0\nburst_usec 0\n'
  expect(cpuCounters(podman)).toEqual({ usageSeconds: 1.642861, periods: 33, throttledPeriods: 32, throttledSeconds: 0.765145 })
  // exec failed, or the container is gone.
  expect(cpuCounters('')).toBeUndefined()
  expect(cpuDelta(cpuCounters(''), cpuCounters(podman))).toBeUndefined()
  expect(cpuDelta(cpuCounters(podman), undefined)).toBeUndefined()
  // Without the CPU controller the file has the usage only.
  const bare = cpuCounters('usage_usec 2000000\nuser_usec 1\nsystem_usec 1\n')
  expect(bare).toEqual({ usageSeconds: 2, periods: null, throttledPeriods: null, throttledSeconds: null })
  expect(cpuDelta(bare, cpuCounters(podman))).toEqual({ usageSeconds: -0.357, periods: null, throttledPeriods: null, throttledSeconds: null })
})

test('percent change', () => {
  expect(percentChange(200, 50)).toBe(-75)
  expect(percentChange(0, 50)).toBeUndefined()
})

test('afterSetUp reports the set-up time of a call that succeeds, fails or rejects', async () => {
  let clock = 0
  const now = () => clock
  const setUp = async () => void (clock += 40)
  const call = (ok: boolean) => async () => {
    clock += 100
    return { ok, bytes: 7 }
  }
  expect(await afterSetUp(setUp, call(true), now)).toEqual({ ok: true, bytes: 7, setUpMs: 40 })
  expect(await afterSetUp(setUp, call(false), now)).toEqual({ ok: false, bytes: 7, setUpMs: 40 })
  // The call rejects after the set-up: only the set-up time is excluded.
  const rejecting = async () => {
    clock += 100
    throw new Error('upload refused')
  }
  expect(await afterSetUp(setUp, rejecting, now)).toEqual({ ok: false, bytes: 0, setUpMs: 40 })
  // No set-up was needed and the call rejects: nothing is excluded.
  expect(await afterSetUp(async () => undefined, rejecting, now)).toEqual({ ok: false, bytes: 0, setUpMs: 0 })
  // The set-up itself rejects: all of it is set-up time.
  const failingSetUp = async () => {
    clock += 25
    throw new Error('no draft')
  }
  expect(await afterSetUp(failingSetUp, call(true), now)).toEqual({ ok: false, bytes: 0, setUpMs: 25 })
})
