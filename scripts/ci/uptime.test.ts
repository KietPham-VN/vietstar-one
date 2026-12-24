// The outside uptime check (task test:ci): when a check fails, and the life of the one incident issue.

import { describe, expect, test } from 'bun:test'
import { announce, ATTEMPTS, AUTHOR, certificate, CERTIFICATE, check, gitHub, readState, title, track, type Api, type Result } from './uptime'

const url = 'https://site.example.test/'
const quiet = async () => {}

describe('check', () => {
  test('one bad answer is not an outage', async () => {
    const answers = [502, 200]
    const result = await check('x', url, async () => ({ status: answers.shift() ?? 500 }), quiet)
    expect(result).toEqual({ name: 'x', ok: true, detail: 'HTTP 200' })
  })

  test('fails after every attempt failed, a redirect included', async () => {
    let calls = 0
    const result = await check('x', url, async () => ({ status: calls++ ? 302 : 503 }), quiet)
    expect(calls).toBe(ATTEMPTS)
    expect(result.ok).toBe(false)
  })

  test('an error never repeats the address', async () => {
    const result = await check('x', url, () => Promise.reject(new Error(`cannot reach ${url}`)), quiet)
    expect(result.ok).toBe(false)
    expect(result.detail).not.toContain('site.example.test')
    const odd = Object.assign(new Error('x'), { code: `failed at ${url}` })
    expect((await check('x', url, () => Promise.reject(odd), quiet)).detail).toBe(`no answer (${ATTEMPTS} attempts)`)
  })
})

test('the certificate fails before it expires, and when it cannot be read', () => {
  const now = new Date('2026-12-24T00:00:00Z')
  expect(certificate(new Date('2027-01-24T00:00:00Z'), now).ok).toBe(true)
  expect(certificate(new Date('2026-12-28T00:00:00Z'), now)).toMatchObject({ ok: false, detail: '4 days left' })
  expect(certificate(null, now).ok).toBe(false)
})

const SITE = 'public entry'
const SERVER = 'server readiness'

/** The three checks and the certificate, of which these fail. */
const results = (...failing: string[]): Result[] =>
  [SITE, SERVER, 'Keycloak realm', CERTIFICATE].map((name) => ({ name, ok: !failing.includes(name), detail: failing.includes(name) ? 'HTTP 503' : 'HTTP 200' }))

interface FakeIssue {
  number: number
  title: string
  body: string
  state: string
  user: { login: string }
  labels: string[]
  pull_request?: object
  comments: { body: string; user: { login: string } }[]
}

/** GitHub's issues in memory; `failOn` makes one kind of request fail. */
function repository(...issues: Partial<FakeIssue>[]) {
  const store = issues.map((issue, i): FakeIssue => ({ number: i + 1, title: '', body: '', state: 'open', user: { login: AUTHOR }, labels: [], comments: [], ...issue }))
  const fake = { store, writes: [] as string[], failOn: '' }
  const api: Api = async (method, path, body) => {
    const [target = '', query = ''] = path.split('?')
    const key = `${method} ${target}`
    if (fake.failOn && key.includes(fake.failOn)) throw new Error(`GitHub API ${key}: HTTP 502`)
    if (method !== 'GET') fake.writes.push(key)
    const fields = body as Partial<FakeIssue>
    const page = Number(new URLSearchParams(query).get('page'))
    const slice = <T>(all: T[]) => all.slice((page - 1) * 100, page * 100)
    const issue = store.find((i) => i.number === Number(target.split('/')[1]))
    if (key === 'GET issues') return slice(store.filter((i) => i.state === 'open' && i.user.login === new URLSearchParams(query).get('creator')))
    if (key === 'POST issues') return store.push({ number: store.length + 1, state: 'open', user: { login: AUTHOR }, comments: [], labels: [], title: '', body: '', ...fields })
    if (!issue) throw new Error(`GitHub API ${key}: HTTP 404`)
    if (method === 'GET') return slice(issue.comments)
    if (method === 'POST') return issue.comments.push({ body: fields.body ?? '', user: { login: AUTHOR } })
    return Object.assign(issue, fields)
  }
  return Object.assign(fake, { run: (...failing: string[]) => track(results(...failing), api, 'run') })
}

describe('an incident', () => {
  test('a certificate warning is not called an outage, and becomes one when the site fails', async () => {
    const github = repository()
    expect(await github.run()).toBe('none')
    expect(await github.run(CERTIFICATE)).toBe('opened')
    const [issue] = github.store
    expect(issue?.title).toStartWith('Certificate warning')

    expect(await github.run(CERTIFICATE, SITE)).toBe('updated')
    expect(issue?.title).toBe('Site down from outside: public entry')
    expect(issue?.comments[0]?.body).toContain('**Now failing**: public entry\n**Still failing**: TLS certificate')

    expect(await github.run(SITE)).toBe('updated')
    expect(issue?.comments[1]?.body).toContain('**Recovered**: TLS certificate')
    expect(github.store).toHaveLength(1)
  })

  test('several failures, partial recovery, another service, then complete recovery', async () => {
    const github = repository()
    await github.run(SITE, SERVER)
    expect(await github.run(SERVER)).toBe('updated')
    expect(await github.run('Keycloak realm')).toBe('updated')
    const [issue] = github.store
    expect(issue?.comments[1]?.body).toContain('**Now failing**: Keycloak realm\n**Recovered**: server readiness')
    expect(await github.run()).toBe('closed')
    expect(issue).toMatchObject({ state: 'closed' })
    expect(issue?.comments[2]?.body).toContain('Every check passes again.')
    expect(await github.run()).toBe('none')
    expect(await github.run(SITE)).toBe('opened')
    expect(github.store).toHaveLength(2)
  })

  test('an unchanged failure writes nothing, however often it is seen', async () => {
    const github = repository()
    await github.run(SITE)
    github.writes = []
    for (let i = 0; i < 3; i++) expect(await github.run(SITE)).toBe('none')
    expect(github.writes).toEqual([])
  })

  test('the state is found behind a hundred comments, and others cannot write it', async () => {
    const chatter = Array.from({ length: 150 }, () => ({ body: 'looking', user: { login: 'owner' } }))
    const github = repository({ title: title([SITE]), body: announce(results(SERVER), [], 'run'), comments: chatter })
    chatter.push({ body: announce(results(SITE), [], 'run'), user: { login: AUTHOR } })
    chatter.push({ body: announce(results(SERVER), [], 'run'), user: { login: 'owner' } })
    expect(await github.run(SITE)).toBe('none')
  })

  test('a damaged state line is announced again and then readable', async () => {
    for (const damaged of ['<!-- vietstar-uptime failing=[oops -->', '<!-- vietstar-uptime failing={"a":1} -->']) {
      expect(readState(damaged)).toBe('unreadable')
      const github = repository({ body: damaged })
      expect(await github.run(SITE)).toBe('updated')
      expect(await github.run(SITE)).toBe('none')
    }
  })

  test('issues and pull requests of others are never touched, whatever they carry', async () => {
    const body = announce(results(SITE), [], 'run')
    const github = repository(
      { body: 'uptime of my laptop', labels: ['uptime'], user: { login: 'owner' } },
      { body, labels: ['uptime'], user: { login: 'owner' } },
      { body: 'a report of another workflow', labels: ['uptime'] },
      { body, labels: ['uptime'], pull_request: {} },
    )
    expect(await github.run()).toBe('none')
    expect(await github.run(SITE)).toBe('opened')
    expect(await github.run()).toBe('closed')
    expect(github.store.map((i) => i.state)).toEqual(['open', 'open', 'open', 'open', 'closed'])
  })
})

describe('when GitHub fails', () => {
  test('a run that could not announce a change is made up for by the next', async () => {
    const github = repository()
    await github.run(SITE)
    github.failOn = 'POST issues/1/comments'
    await expect(github.run(SITE, SERVER)).rejects.toThrow('HTTP 502')
    github.failOn = ''
    expect(await github.run(SITE, SERVER)).toBe('updated')
    expect(github.store[0]?.comments).toHaveLength(1)
  })

  test('a title or a close that failed is repeated without a second comment', async () => {
    const github = repository()
    await github.run(CERTIFICATE)
    github.failOn = 'PATCH'
    await expect(github.run(SITE)).rejects.toThrow('HTTP 502')
    github.failOn = ''
    expect(await github.run(SITE)).toBe('none')
    expect(github.store[0]?.title).toBe(title([SITE]))
    github.failOn = 'PATCH'
    await expect(github.run()).rejects.toThrow('HTTP 502')
    github.failOn = ''
    expect(await github.run()).toBe('closed')
    expect(github.store[0]?.comments).toHaveLength(2)
  })

  test('the client reports the request and the status, not the answer or the token', async () => {
    const urls: string[] = []
    const api = gitHub('owner/name', 'synthetic', async (address) => {
      urls.push(address.href)
      return new Response('a private detail', { status: urls.length > 1 ? 500 : 200, headers: { 'content-type': 'application/json' } })
    })
    await expect(api('GET', 'issues?state=open')).rejects.toThrow()
    await expect(api('GET', 'issues?state=open')).rejects.toThrow('GitHub API GET issues: HTTP 500')
    expect(urls[0]).toBe('https://api.github.com/repos/owner/name/issues?state=open')
    expect(() => gitHub('owner/name/../x', 'synthetic')).toThrow('owner/name')
  })
})
