// The outside uptime check (.github/workflows/uptime.yml, docs/infrastructure/monitoring.md): asks the public site
// from GitHub's network, so it also notices what the monitoring stack on the same machine cannot. A check fails only
// after every attempt failed. One GitHub issue is open for as long as anything fails; GitHub mails the repository's
// watchers when it opens, when a comment reports that other checks fail than before, and when it closes. The issue
// names the check and the kind of answer, never the address.
//   UPTIME_URL=https://<host> GITHUB_REPOSITORY=<owner/name> GITHUB_TOKEN=... bun scripts/ci/uptime.ts

import { connect } from 'node:tls'

export const LABEL = 'uptime'
export const AUTHOR = 'github-actions[bot]'
export const ATTEMPTS = 3
const PAUSE_MS = 20_000
const TIMEOUT_MS = 10_000
const CERTIFICATE_DAYS = 7

export const CHECKS = [
  { name: 'public entry', path: '/' },
  { name: 'server readiness', path: '/api/readyz' },
  { name: 'Keycloak realm', path: '/auth/realms/vietstar' },
] as const

export const CERTIFICATE = 'TLS certificate'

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
      const kind = error instanceof Error ? ((error as { code?: unknown }).code ?? error.name) : ''
      detail = typeof kind === 'string' && /^\w{1,40}$/.test(kind) ? kind : 'no answer'
    }
    if (attempt < ATTEMPTS) await sleep(PAUSE_MS)
  }
  return { name, ok: false, detail: `${detail} (${ATTEMPTS} attempts)` }
}

export function certificate(expires: Date | null, now: Date): Result {
  if (!expires) return { name: CERTIFICATE, ok: false, detail: 'could not be read' }
  const days = Math.floor((expires.getTime() - now.getTime()) / 86_400_000)
  return { name: CERTIFICATE, ok: days >= CERTIFICATE_DAYS, detail: `${days} days left` }
}

// The incident's state is a hidden line in the text that announced it: the issue's body, then each comment. State and
// notification are therefore one write, and an interrupted run cannot leave one without the other.
const STATE = /<!-- vietstar-uptime failing=(.*?) -->/

const stateLine = (failing: string[]) => `<!-- vietstar-uptime failing=${JSON.stringify(failing)} -->`

/** The failing checks a text recorded; `null` when it records none, `'unreadable'` when the line was damaged. */
export function readState(text: string | null | undefined): string[] | 'unreadable' | null {
  const found = STATE.exec(text ?? '')
  if (!found) return null
  try {
    const value: unknown = JSON.parse(found[1] ?? '')
    return Array.isArray(value) && value.every((name) => typeof name === 'string') ? value : 'unreadable'
  } catch {
    return 'unreadable'
  }
}

/** A certificate close to its end is a warning, not an outage. */
export function title(failing: string[]): string {
  const down = failing.filter((name) => name !== CERTIFICATE)
  return down.length ? `Site down from outside: ${down.join(', ')}` : 'Certificate warning: it ends soon or could not be read, the site still answers'
}

/** What changed since the last announcement, with every check's current answer. */
export function announce(results: Result[], before: string[], run: string): string {
  const failing = results.filter((r) => !r.ok).map((r) => r.name)
  const line = (label: string, names: string[]) => (names.length ? [`${label}: ${names.join(', ')}`] : [])
  return [
    ...line('**Now failing**', failing.filter((name) => !before.includes(name))),
    ...line('**Still failing**', failing.filter((name) => before.includes(name))),
    ...line('**Recovered**', before.filter((name) => !failing.includes(name))),
    ...(failing.length ? [] : ['Every check passes again.']),
    '',
    ...results.map((r) => `- ${r.ok ? 'ok' : '**failed**'}: ${r.name}, ${r.detail}`),
    '',
    `Run: ${run}`,
    'What to do: docs/infrastructure/monitoring.md#uptime-from-outside in the private documentation (vietstar-docs, team members). This issue closes itself when every check passes.',
    stateLine(failing),
  ].join('\n')
}

interface Entry {
  body?: string | null
  user?: { login?: string } | null
}
interface Issue extends Entry {
  number: number
  title: string
  pull_request?: unknown
}
export type Api = (method: string, path: string, body?: unknown) => Promise<unknown>

const PAGE = 100

async function every<T>(api: Api, path: string): Promise<T[]> {
  const all: T[] = []
  for (let page = 1; ; page++) {
    const items = (await api('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`)) as T[]
    all.push(...items)
    if (items.length < PAGE) return all
  }
}

const ours = (entry: Entry) => entry.user?.login === AUTHOR && readState(entry.body) !== null

/**
 * Brings the incident issue in line with the results and tells what it did. Only issues this workflow opened count
 * (its author and its state line), whatever label others use; the label is for people, so a missing one changes nothing.
 */
export async function track(results: Result[], api: Api, run: string): Promise<'none' | 'opened' | 'updated' | 'closed'> {
  const failing = results.filter((r) => !r.ok).map((r) => r.name)
  const listed = await every<Issue>(api, `issues?state=open&creator=${encodeURIComponent(AUTHOR)}`)
  const incidents = listed.filter((issue) => !issue.pull_request && ours(issue)).sort((a, b) => a.number - b.number)
  const [incident] = incidents
  if (!incident) {
    if (!failing.length) return 'none'
    await api('POST', 'issues', { title: title(failing), body: announce(results, [], run), labels: [LABEL] })
    return 'opened'
  }

  const path = issuePath(incident.number)
  const comments = (await every<Entry>(api, `${path}/comments`)).filter(ours)
  const state = readState((comments.at(-1) ?? incident).body)
  const known = Array.isArray(state) ? state : null
  const changed = known === null || known.length !== failing.length || failing.some((name) => !known.includes(name))
  if (changed) await api('POST', `${path}/comments`, { body: announce(results, known ?? [], run) })
  if (!failing.length) {
    // More than one only if somebody reopened an old incident.
    for (const { number } of incidents) await api('PATCH', issuePath(number), { state: 'closed', state_reason: 'completed' })
    return 'closed'
  }
  if (incident.title !== title(failing)) await api('PATCH', path, { title: title(failing) })
  return changed ? 'updated' : 'none'
}

function issuePath(number: number): string {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('GitHub API: an issue without a number')
  return `issues/${encodeURIComponent(number)}`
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

/** The certificate's end; one lost connection is not a warning. */
async function readExpiry(host: string, port: number): Promise<Date | null> {
  for (let attempt = 1; ; attempt++) {
    const date = await expiry(host, port)
    if (date || attempt === ATTEMPTS) return date
    await Bun.sleep(PAUSE_MS)
  }
}

export function gitHub(repository: string, token: string, send: (url: URL, init: RequestInit) => Promise<Response> = fetch): Api {
  const [owner, name] = /^[\w.-]+\/[\w.-]+$/.test(repository) ? repository.split('/') : []
  if (!owner || !name) throw new Error('GITHUB_REPOSITORY must be owner/name.')
  return async (method, path, body) => {
    const response = await send(new URL(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/${path}`, 'https://api.github.com'), {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`GitHub API ${method} ${path.split('?')[0]}: HTTP ${response.status}`)
    return response.json()
  }
}

async function main() {
  const { UPTIME_URL, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_RUN_ID } = process.env
  if (!UPTIME_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) throw new Error('UPTIME_URL, GITHUB_REPOSITORY and GITHUB_TOKEN are required.')
  if (!URL.canParse(UPTIME_URL) || new URL(UPTIME_URL).protocol !== 'https:') throw new Error('UPTIME_URL must be an https address.')
  const site = new URL(UPTIME_URL)

  const get: Get = (url) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
  const results = await Promise.all([
    ...CHECKS.map(({ name, path }) => check(name, new URL(path, site).href, get, Bun.sleep)),
    readExpiry(site.hostname, Number(site.port || 443)).then((date) => certificate(date, new Date())),
  ])
  for (const r of results) console.log(`${r.ok ? 'ok    ' : '::warning::FAILED'} ${r.name}: ${r.detail}`)

  // The run fails only when it could not do its work: a red run every ten minutes would mail the owner every ten minutes.
  const run = `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
  console.log(`issue: ${await track(results, gitHub(GITHUB_REPOSITORY, GITHUB_TOKEN), run)}`)
}

if (import.meta.main) await main()
