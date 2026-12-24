// The outside uptime check (.github/workflows/uptime.yml, docs/infrastructure/monitoring.md): asks the public site
// from GitHub's network, so it also notices what the monitoring stack on the same machine cannot. A check fails only
// after every attempt failed. A failure opens one GitHub issue (GitHub mails the repository's watchers) and the
// recovery closes it. The issue names the check and the answer, never the address.
//   UPTIME_URL=https://<host> GITHUB_REPOSITORY=<owner/name> GITHUB_TOKEN=... bun scripts/ci/uptime.ts

import { connect } from 'node:tls'

export const LABEL = 'uptime'
export const ATTEMPTS = 3
const PAUSE_MS = 20_000
const TIMEOUT_MS = 10_000
const CERTIFICATE_DAYS = 7

export const CHECKS = [
  { name: 'public entry', path: '/' },
  { name: 'server readiness', path: '/api/readyz' },
  { name: 'Keycloak realm', path: '/auth/realms/vietstar' },
] as const

export interface Result {
  name: string
  ok: boolean
  detail: string
}

type Get = (url: string) => Promise<{ status: number }>
type Sleep = (ms: number) => Promise<unknown>

/** One check: healthy as soon as an attempt answers 200, failed when none does. */
export async function check(name: string, url: string, get: Get, sleep: Sleep): Promise<Result> {
  let detail = ''
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const { status } = await get(url)
      if (status === 200) return { name, ok: true, detail: 'HTTP 200' }
      detail = `HTTP ${status}`
    } catch (error) {
      // The message can hold the address; the kind of error is enough.
      detail = error instanceof Error ? ((error as { code?: string }).code ?? error.name) : 'no answer'
    }
    if (attempt < ATTEMPTS) await sleep(PAUSE_MS)
  }
  return { name, ok: false, detail: `${detail} (${ATTEMPTS} attempts)` }
}

export function certificate(expires: Date | null, now: Date): Result {
  const name = 'TLS certificate'
  if (!expires) return { name, ok: false, detail: 'could not be read' }
  const days = Math.floor((expires.getTime() - now.getTime()) / 86_400_000)
  return { name, ok: days >= CERTIFICATE_DAYS, detail: `${days} days left` }
}

export type Action = { kind: 'none' } | { kind: 'open'; title: string; body: string } | { kind: 'close'; issue: number; body: string }

/** What to do about the issue: one stays open for as long as anything fails. */
export function decide(results: Result[], openIssue: number | null, run: string): Action {
  const failed = results.filter((r) => !r.ok)
  if (failed.length && openIssue === null) {
    const rows = results.map((r) => `- ${r.ok ? 'ok' : '**failed**'}: ${r.name}, ${r.detail}`)
    return {
      kind: 'open',
      title: `Site down from outside: ${failed.map((r) => r.name).join(', ')}`,
      body: [...rows, '', `Run: ${run}`, 'What to do: docs/infrastructure/monitoring.md#uptime-from-outside. This issue closes itself on recovery.'].join('\n'),
    }
  }
  if (!failed.length && openIssue !== null) return { kind: 'close', issue: openIssue, body: `Recovered: every check passes again.\n\nRun: ${run}` }
  return { kind: 'none' }
}

function expiry(host: string, port: number): Promise<Date | null> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, servername: host, timeout: TIMEOUT_MS }, () => {
      resolve(new Date(socket.getPeerCertificate().valid_to))
      socket.destroy()
    })
    const fail = () => {
      resolve(null)
      socket.destroy()
    }
    socket.on('error', fail)
    socket.on('timeout', fail)
  })
}

async function main() {
  const { UPTIME_URL, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_RUN_ID, GITHUB_API_URL = 'https://api.github.com' } = process.env
  if (!UPTIME_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) throw new Error('UPTIME_URL, GITHUB_REPOSITORY and GITHUB_TOKEN are required.')
  const site = new URL(UPTIME_URL)
  if (site.protocol !== 'https:') throw new Error('UPTIME_URL must be an https address.')

  const get: Get = (url) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
  const results = await Promise.all([
    ...CHECKS.map(({ name, path }) => check(name, new URL(path, site).href, get, Bun.sleep)),
    expiry(site.hostname, Number(site.port || 443)).then((date) => certificate(date, new Date())),
  ])
  for (const r of results) console.log(`${r.ok ? 'ok    ' : 'FAILED'} ${r.name}: ${r.detail}`)

  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
      method,
      headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`GitHub API ${method} ${path.split('?')[0]}: HTTP ${response.status}`)
    return response.json()
  }
  const open = (await api('GET', `issues?state=open&labels=${LABEL}&per_page=1`)) as { number: number }[]
  const run = `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
  const action = decide(results, open[0]?.number ?? null, run)
  if (action.kind === 'open') await api('POST', 'issues', { title: action.title, body: action.body, labels: [LABEL] })
  if (action.kind === 'close') {
    await api('POST', `issues/${action.issue}/comments`, { body: action.body })
    await api('PATCH', `issues/${action.issue}`, { state: 'closed' })
  }
  console.log(`issue: ${action.kind}`)
  if (results.some((r) => !r.ok)) process.exit(1)
}

if (import.meta.main) await main()
