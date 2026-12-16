// Session continuity probe for a blue-green rehearsal (docs/deployment/blue-green.md):
// signs in once through the BFF and Keycloak, as a browser would, then calls
// AuthService.GetCurrentUser with that session cookie every $INTERVAL_MS for
// $DURATION_MS (or until the file $STOP_FILE exists) while deploys and
// rollbacks switch the live slot. Prints one JSON summary: calls and failures.
//
// TARGET is the edge's loopback origin, PUBLIC_URL the instance's public URL
// (Keycloak and the BFF redirect there; the probe follows through TARGET with
// that Host). USERNAME_TO_SIGN_IN names the account; its password arrives on standard
// input only, never in the environment or arguments. A temporary password is
// replaced with the same value at Keycloak's update-password form. READY_FILE
// is written once the session is established.
import { existsSync } from 'node:fs'

const target = process.env.TARGET ?? 'http://127.0.0.1:18190'
const publicUrl = new URL(process.env.PUBLIC_URL ?? 'https://localhost')
const username = process.env.USERNAME_TO_SIGN_IN ?? ''
const duration = Number(process.env.DURATION_MS ?? 10000)
const interval = Number(process.env.INTERVAL_MS ?? 250)
const stopFile = process.env.STOP_FILE
const password = (await new Response(Bun.stdin.stream()).text()).trim()
if (!username || !password) throw new Error('USERNAME_TO_SIGN_IN and a password on standard input are required')

const cookies = new Map<string, string>()
function remember(response: Response) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';')
    const at = pair.indexOf('=')
    const name = pair.slice(0, at).trim()
    const value = pair.slice(at + 1)
    if (/max-age=0|expires=thu, 01 jan 1970/i.test(line) || value === '') cookies.delete(name)
    else cookies.set(name, value)
  }
}

// Maps an address of the public origin to the loopback edge.
function local(url: string): string {
  const parsed = new URL(url, publicUrl)
  if (parsed.host !== publicUrl.host) throw new Error(`redirected off the origin: ${parsed.host}`)
  return target + parsed.pathname + parsed.search
}

async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('Host', publicUrl.host)
  if (cookies.size) headers.set('Cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '))
  const response = await fetch(local(url), { ...init, headers, redirect: 'manual' })
  remember(response)
  return response
}

// Follows redirects within the origin; returns the final response and its address.
async function follow(url: string, init: RequestInit = {}): Promise<[Response, string]> {
  let response = await request(url, init)
  for (let hops = 0; response.status >= 300 && response.status < 400; hops++) {
    if (hops > 10) throw new Error('too many redirects')
    url = new URL(response.headers.get('location') ?? '', new URL(url, publicUrl)).toString()
    response = await request(url)
  }
  return [response, url]
}

// The sign-in and update-password forms' action, from the Keycloak page (its
// theme context or the rendered form).
function formAction(html: string, page: string): string {
  const match = html.match(/"(?:loginAction|loginResetCredentialsUrl|loginRestartFlowUrl)"\s*:\s*"([^"]+)"/) ?? html.match(/<form[^>]*action="([^"]+)"/)
  if (!match) throw new Error(`no form on ${page}: ${html.slice(0, 300)}`)
  return match[1].replace(/&amp;/g, '&').replace(/\\u0026/g, '&').replace(/\\\//g, '/')
}

async function submit(action: string, fields: Record<string, string>): Promise<[Response, string]> {
  return follow(action, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })
}

async function signIn() {
  let [page, url] = await follow(new URL('/api/auth/login?returnUrl=%2Fadmin', publicUrl).toString())
  let html = await page.text()
  ;[page, url] = await submit(formAction(html, url), { username, password, credentialId: '' })
  html = await page.text()
  if (new URL(url).pathname.startsWith('/auth/')) {
    // A temporary password: Keycloak asks for a new one before it returns to the BFF.
    const pageId = html.match(/"pageId"\s*:\s*"([^"]+)"/)?.[1] ?? (/password-new/.test(html) ? 'login-update-password.ftl' : 'unknown')
    if (!pageId.startsWith('login-update-password')) throw new Error(`sign-in stopped at ${new URL(url).pathname} (page ${pageId}, HTTP ${page.status})`)
    ;[page, url] = await submit(formAction(html, url), { 'password-new': password, 'password-confirm': password })
    await page.text()
    if (new URL(url).pathname.startsWith('/auth/')) throw new Error('the password update did not finish the sign-in')
  }
}

// One authenticated gRPC-Web call; the trailer frame carries grpc-status.
async function currentUser(): Promise<{ ok: boolean; status: string }> {
  const response = await request(new URL('/vietstar.identity.v1.AuthService/GetCurrentUser', publicUrl).toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1', Origin: publicUrl.origin },
    body: new Uint8Array(5),
  })
  const body = new TextDecoder('latin1').decode(await response.arrayBuffer())
  const status = response.headers.get('grpc-status') ?? body.match(/grpc-status:\s*(\d+)/)?.[1] ?? 'none'
  return { ok: response.status === 200 && status === '0', status: `${response.status}/${status}` }
}

// Account changes reach Keycloak through the outbox: a new account may not be
// there yet, and a sign-out everywhere (recover-admin) may still end a session
// made just after it. So the probe signs in again until a session has lasted
// $SETTLE_MS, then writes $READY_FILE and starts watching.
async function establish() {
  const settle = Number(process.env.SETTLE_MS ?? 10000)
  const deadline = Date.now() + Number(process.env.SIGN_IN_TIMEOUT_MS ?? 120000)
  for (let attempt = 1; ; attempt++) {
    let problem: string
    try {
      cookies.clear()
      await signIn()
      await Bun.sleep(settle)
      const check = await currentUser()
      if (check.ok) return console.error(`signed in (attempt ${attempt}); watching the session`)
      problem = `GetCurrentUser answered ${check.status}`
    } catch (error) {
      problem = String(error)
    }
    if (Date.now() > deadline) throw new Error(`no lasting session: ${problem}`)
    await Bun.sleep(3000)
  }
}

await establish()
if (process.env.READY_FILE) await Bun.write(process.env.READY_FILE, 'ready')
const failures: { at: string; status: string }[] = []
let calls = 0
const deadline = Date.now() + duration
while (Date.now() < deadline && !(stopFile && existsSync(stopFile))) {
  calls++
  try {
    const result = await currentUser()
    if (!result.ok) failures.push({ at: new Date().toISOString(), status: result.status })
  } catch (error) {
    failures.push({ at: new Date().toISOString(), status: String(error) })
  }
  await Bun.sleep(interval)
}
console.log(JSON.stringify({ calls, failures }))
