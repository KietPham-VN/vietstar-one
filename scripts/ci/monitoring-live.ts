// Runs the monitoring stack against a running candidate stack and checks what no unit test can: that the metrics the
// alerts and the dashboard ask for exist, that alerts fire and recover, that nothing a person typed is stored, and that
// neither a plan, a refused configuration nor a missing collector disturbs anything (the monitoring-live job).
//   candidate.ps1 up -Telemetry, then: VIETSTAR_MONITORING_STATE_DIR=<new directory> bun scripts/ci/monitoring-live.ts
// On Docker or rootless Podman; MONITORING_WATCHED and E2E_BASE_URL name a disposable DEMO instance instead.
// It stops the watched worker and Keycloak for some minutes and removes the monitoring stack at the end.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import dashboard from '../../infra/config/monitoring/grafana/overview.json'
import { check, command, docker, finish, images, PREFIX, printed, PUBLIC_URL, pwsh, until, useWatchedEngine, WATCHED } from './live'

const ROOT = resolve(import.meta.dir, '../..')
const STATE = join(process.env.VIETSTAR_MONITORING_STATE_DIR ?? '', PREFIX)
const GRAFANA = 'http://127.0.0.1:3301'
const MARK = `zq${Date.now().toString(36)}`
// The candidate's public port listens on loopback, which a container reaches on Docker Desktop only.
const PUBLIC_REACHABLE = process.platform === 'win32'
if (!process.env.VIETSTAR_MONITORING_STATE_DIR) throw new Error('Set VIETSTAR_MONITORING_STATE_DIR to a new directory.')

const monitoring = async (args: string[], input?: string) =>
  Bun.stripANSI(await command(['pwsh', '-NoProfile', '-File', 'infra/scripts/monitoring.ps1', ...args, '-Watch', WATCHED], { cwd: ROOT, input }))

let password = ''
async function grafana(path: string, credentials = `admin:${password}`): Promise<Response> {
  return fetch(GRAFANA + path, { headers: { Authorization: `Basic ${btoa(credentials)}` } })
}
async function ask<T>(path: string): Promise<T> {
  const response = await grafana(path)
  if (!response.ok) throw new Error(`${path.split('?')[0]}: HTTP ${response.status}`)
  return (await response.json()) as T
}
interface Series {
  metric: Record<string, string>
  value: [number, string]
}
const query = async (expression: string) =>
  (await ask<{ data: { result: Series[] } }>(`/api/datasources/proxy/uid/prometheus/api/v1/query?query=${encodeURIComponent(expression)}`)).data.result
const alerts = async (matcher: string) => query(`ALERTS{${matcher}}`)
async function logs(selector: string): Promise<string[]> {
  const range = `&start=${Date.now() - 3_600_000}000000&limit=1000`
  const answer = await ask<{ data: { result: { values: [string, string][] }[] } }>(`/api/datasources/proxy/uid/loki/loki/api/v1/query_range?query=${encodeURIComponent(selector)}${range}`)
  return answer.data.result.flatMap((stream) => stream.values.map(([, line]) => line))
}

// A stack beside the watched one: labelled like it, but another instance's.
const STRANGER = `${PREFIX}-stranger`
const startStranger = () =>
  docker([
    ...['run', '-d', '--name', STRANGER, '--memory', '64m', '--network', 'none'],
    ...['--label', `io.vietstar-one.instance=${WATCHED}-other`, '--label', 'io.vietstar-one.role=server'],
    ...[images.bun, 'bun', '-e', `setInterval(() => console.log('info: stranger ${MARK}stranger'), 1000)`],
  ])

const containers = () => docker(['ps', '--no-trunc', '--filter', `label=io.vietstar-one.instance=${PREFIX}`, '--format', '{{.ID}} {{.Names}}'])

/** Every mounted file's path and hash. The files are synthetic; only hashes are kept. */
function mountedFiles(): string {
  const list = (directory: string): string[] => readdirSync(directory).flatMap((name) => (statSync(join(directory, name)).isDirectory() ? list(join(directory, name)) : [join(directory, name)]))
  const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
  return ['mounted', 'mounted-secrets'].flatMap((name) => list(join(STATE, name))).sort((a, b) => a.localeCompare(b)).map((file) => `${file} ${hash(file)}`).join('\n')
}

function expectThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const visit = async () =>
  JSON.parse(
    await docker([
      ...['run', '--rm', '--network', `${WATCHED}-network`, '-e', `TARGET=http://${WATCHED}-caddy:8080`, '-e', `MARK=${MARK}`],
      ...['-e', `PUBLIC_URL=${PUBLIC_URL}`],
      ...['-v', `${join(ROOT, 'scripts/ci/monitoring-traffic.ts').replaceAll('\\', '/')}:/traffic.ts:ro`, images.bun, 'bun', '/traffic.ts'],
    ]),
  ) as Record<string, string | number>

async function data() {
  await check('every metric an alert asks for exists, with the labels it asks for', async () => {
    const rules = await Bun.file(join(ROOT, 'infra/config/monitoring/prometheus/alerts.yml')).text()
    const names = new Set(rules.match(/\b(?:vietstar|container|node|dotnet|http|probe|alertmanager)_[A-Za-z_]+(?:\{job="[a-z-]+"\})?/g))
    // They exist only after a backup, and only where the public address is reachable.
    const absent = [/^vietstar_backup_last_/, /^http_response_status_code$/, ...(PUBLIC_REACHABLE ? [] : [/^probe_ssl_/])]
    const wanted = [...names].filter((name) => !absent.some((pattern) => pattern.test(name)))
    expectThat(wanted.length > 15, `only ${wanted.length} names found in the rules`)
    const missing = async () => (await Promise.all(wanted.map(async (name) => ((await query(name)).length ? '' : name)))).filter(Boolean)
    await until('all metrics', 150, async () => {
      const names = await missing()
      if (names.length) throw new Error(`missing: ${names.join(', ')}`)
      return true
    })
  })
  await check('every panel of the dashboards returns data', async () => {
    const quiet = ['Backup age', 'Failed RPCs', 'Restarts (a deployment counts once)', ...(PUBLIC_REACHABLE ? [] : ['Certificate'])]
    const frontend = (await Bun.file(join(ROOT, 'infra/config/monitoring/grafana/frontend.json')).json()) as typeof dashboard
    const panels = [...dashboard.panels, ...frontend.panels].flatMap((panel) => ('targets' in panel && !quiet.includes(panel.title) ? [panel] : [])) as { title: string; datasource: { type: string }; targets: { expr: string }[] }[]
    const expression = (text: string) => text.replaceAll('$__rate_interval', '5m').replaceAll('$__range', '15m').replaceAll('$__auto', '15m')
    const isNumber = (answer: unknown) => !(answer as Partial<Series>).value?.includes('NaN')
    const shown = async (some: typeof panels) => {
      for (const panel of some) {
        for (const { expr } of panel.targets) {
          const logSource = /^(?:sum|topk)/.test(expr) ? lokiMetric : logs
          const source = panel.datasource.type === 'prometheus' ? query : logSource
          await until(`"${panel.title}" (${expr})`, 150, async () => (await source(expression(expr))).some(isNumber))
        }
      }
    }
    // A rate needs a second visit: the first one only begins the series.
    await until('what the browser measured', 150, async () => (await query('vietstar_client_cls_count')).length > 0)
    // A failed call often happens once, so its panel shows the first one.
    const once = panels.filter((panel) => panel.title === 'Failed calls browsers saw')
    expectThat(once.length === 1, 'no panel of failed calls')
    await shown(once)
    await visit()
    await shown(panels)
  })
  await check('a call the browser saw fail leads by its request ID to the line and the trace of the server', async () => {
    expectThat(/^[0-9a-f-]{36}$/.test(requestId), `no request ID: ${requestId}`)
    await until('the browser and the server naming the call', 60, async () => {
      const lines = await logs(`{role="server"} |= "${requestId}"`)
      return lines.some((line) => line.includes('browser call failed')) && lines.some((line) => line.includes(' rpc '))
    })
    const search = `/api/datasources/proxy/uid/tempo/api/search?q=${encodeURIComponent(`{ span.vietstar.request_id = "${requestId}" }`)}`
    await until('its trace', 60, async () => ((await ask<{ traces?: unknown[] }>(search)).traces?.length ?? 0) > 0)
  })
  await check('what a page measured has the labels of the closed lists only', async () => {
    const series = await query('{__name__=~"vietstar_client_(lcp_seconds|inp_seconds|cls)_count"}')
    const labels = [...new Set(series.map(({ metric }) => `${metric.route} ${metric.device}`))].sort((a, b) => a.localeCompare(b))
    expectThat(labels.join() === '/contact mobile,/products/:slug mobile,other mobile', `found: ${labels.join(', ')}`)
  })
  await check('every rule was evaluated, without an error', async () => {
    interface Rule {
      name: string
      health: string
      lastEvaluation: string
    }
    const wanted = (await Bun.file(join(ROOT, 'infra/config/monitoring/prometheus/alerts.yml')).text()).match(/^ +- (?:alert|record): /gm)?.length
    const answer = await ask<{ data: { groups: { rules: Rule[] }[] } }>('/api/datasources/proxy/uid/prometheus/api/v1/rules')
    const rules = answer.data.groups.flatMap((group) => group.rules)
    // The zero time stands for a rule that never ran.
    const bad = rules.filter((rule) => rule.health !== 'ok' || !(Date.parse(rule.lastEvaluation) > 0))
    expectThat(rules.length === wanted && !bad.length, `${rules.length} of ${wanted} rules; not evaluated: ${bad.map((rule) => rule.name).join(', ')}`)
    console.log(`        ${rules.length} rules`)
  })
  await check('a quiet stack raises no alert', async () => {
    const active = (await alerts('alertname!="Watchdog"')).filter(({ metric }) => PUBLIC_REACHABLE || metric.probe !== 'public')
    expectThat(!active.length, active.map(({ metric }) => `${metric.alertname} ${metric.alertstate} ${metric.job ?? metric.probe ?? ''}`).join('; '))
  })
}
const lokiMetric = async (expression: string) =>
  (await ask<{ data: { result: unknown[] } }>(`/api/datasources/proxy/uid/loki/loki/api/v1/query?query=${encodeURIComponent(expression)}`)).data.result

async function scope() {
  await check('one request is found in the metrics, in the log and as a trace, by its identifier', async () => {
    expectThat(/^[0-9a-f-]{36}$/.test(requestId), `the answer names no request: ${requestId}`)
    await until('the metric', 120, async () => (await query('vietstar_rpc_server_duration_seconds_count{rpc_method=~".*SubmitLead",rpc_grpc_status_code="OK"} > 0')).length > 0)
    await until('the log line', 60, async () => (await logs(`{role="server"} |= "id ${requestId}"`)).some((line) => line.includes('SubmitLead')))
    const search = `/api/datasources/proxy/uid/tempo/api/search?q=${encodeURIComponent(`{ span.vietstar.request_id = "${requestId}" }`)}`
    await until('the trace', 60, async () => ((await ask<{ traces?: unknown[] }>(search)).traces ?? []).length === 1)
  })
  await check('every container of the watched stack and of this one is measured, and no other', async () => {
    const instances = await Promise.all([WATCHED, PREFIX].map((name) => docker(['ps', '--filter', `label=io.vietstar-one.instance=${name}`, '--format', '{{.Names}}'])))
    const running = instances.flatMap((names) => names.split('\n').filter(Boolean)).sort((a, b) => a.localeCompare(b))
    await until('the containers', 150, async () => {
      const names = (await query('container_last_seen > time() - 90')).map(({ metric }) => metric.name).sort((a, b) => a.localeCompare(b))
      if (names.join() !== running.join()) throw new Error(`measured ${names.join(', ')}; running ${running.join(', ')}`)
      return true
    })
    // It ran and printed all the while; a missing line would otherwise prove nothing.
    expectThat((await printed(STRANGER)).includes(`${MARK}stranger`), 'the other stack printed nothing')
    expectThat(!(await logs(`{role="server"} |= "${MARK}stranger"`)).length, "another stack's log was collected")
  })
  await check('the engine is read through the proxy only by the collector, and only what it needs', async () => {
    // From a container's network position: the collector's own, or another one in this network.
    const ask = async (network: string, requests: string[][]) => {
      const script = `const found = []
        for (const [method, path] of ${JSON.stringify(requests)}) found.push(await fetch('http://socket-proxy:2375' + path, { method }).then((r) => r.status, () => 0))
        console.log(JSON.stringify(found))`
      return JSON.parse(await docker(['run', '--rm', '--network', network, images.bun, 'bun', '-e', script])) as number[]
    }
    const [allowed, ...refused] = await ask(`container:${PREFIX}-alloy`, [
      ['GET', '/version'],
      // Would change the engine, read any file of a container, and use Podman's own interface.
      ['POST', '/containers/create'],
      ['GET', `/containers/${PREFIX}-grafana/archive?path=/etc/hostname`],
      ['GET', '/v5.0.0/libpod/info'],
      ['GET', '/libpod/info'],
    ])
    expectThat(allowed === 200 && refused.every((status) => status === 403 || status === 405), `the collector got ${allowed}; ${refused.join(', ')}`)
    const [other] = await ask(`${PREFIX}-network`, [['GET', '/version']])
    expectThat(other === 403, `another container got ${other}`)
  })
  await check('the disks are the two that hold data, and no memory file system', async () => {
    const disks = (await query('node_filesystem_size_bytes')).map(({ metric }) => metric.mountpoint).sort((a, b) => a.localeCompare(b))
    expectThat(disks.join() === '/host/metrics,/var/lib/alloy/data', `measured: ${disks.join(', ')}`)
  })
  await check('Grafana answers on loopback only: no other port, no route of the edge, no name in the watched network', async () => {
    const ports = await docker(['ps', '--filter', `label=io.vietstar-one.instance=${PREFIX}`, '--format', '{{.Names}}\t{{.Ports}}'])
    // An exposed port without an address in front is not published.
    const published = ports.split('\n').flatMap((line) => (line.split('\t')[1] ?? '').split(', ').filter((port) => port.includes('->')))
    expectThat(published.join() === '127.0.0.1:3301->3000/tcp', `published: ${published.join(', ')}`)
    expectThat(answers.grafanaRoutes === '' && answers.grafanaDirect === 'unreachable', `from the watched network: ${JSON.stringify(answers)}`)
  })
}

async function privacy() {
  const raw = (role: string) => printed(`${WATCHED}-${role}`)
  const roles = (await docker(['ps', '--filter', `label=io.vietstar-one.instance=${WATCHED}`, '--format', '{{.Names}}'])).split('\n').map((name) => name.replace(`${WATCHED}-`, ''))
  const leaks = (text: string) => [...new Set(text.match(new RegExp(`${MARK}[a-z]+`, 'g')))]

  await check("the applications' own logs hold nothing a visitor typed", async () => {
    for (const role of roles.filter((name) => /^(?:server|web|worker)/.test(name))) expectThat(!leaks(await raw(role)).length, `${role}: ${leaks(await raw(role)).join(', ')}`)
    const edge = await raw('caddy')
    expectThat(!leaks(edge).length, `caddy: ${leaks(edge).join(', ')}`)
    // The sign-in's redirects hold values that work once.
    expectThat(edge.includes('"Location":["') && !/"Location":\["[^"]*\?./.test(edge), 'caddy: no redirect logged, or one with its query string')
  })
  await check('the central logs hold the events, and nothing a visitor typed', async () => {
    await until('the browser error', 60, async () => (await logs('{role="server"} |= "browser error Other code - at /admin/users/* frames main-ABCDEFGH.js:1:2345"')).length > 0)
    await until('the refused sign-in', 60, async () => (await logs('{role="keycloak"} |= "LOGIN_ERROR"')).length > 0)
    await until('the visit at the edge', 60, async () => (await logs('{role="caddy"} |= "SubmitLead"')).length > 0)
    const found = await logs(`{role=~".+"} |= "${MARK}"`)
    expectThat(!found.length, `${found.length} lines, the first: ${found[0]}`)
  })
  await check('the traces hold the requests, and nothing a visitor typed', async () => {
    const search = '/api/datasources/proxy/uid/tempo/api/search?limit=200&q=%7B%7D'
    const { traces } = await until('traces', 60, async () => {
      const found = await ask<{ traces?: { traceID: string; rootTraceName?: string }[] }>(search)
      return found.traces?.some((trace) => trace.rootTraceName?.includes('SubmitLead')) ? { traces: found.traces } : null
    }).then((found) => found ?? { traces: [] })
    for (const { traceID } of traces) {
      const response = await grafana(`/api/datasources/proxy/uid/tempo/api/traces/${traceID}`)
      const text = await response.text()
      // Without at least one span, an error page or an empty trace would pass as one without leaks. Invalid JSON throws.
      let spans = 0
      const count = (key: string, value: unknown) => {
        if (key === 'spans' && Array.isArray(value)) spans += value.length
        return value
      }
      if (response.ok) JSON.parse(text, count)
      expectThat(spans > 0, `trace ${traceID}: HTTP ${response.status}, ${text.slice(0, 200)}`)
      expectThat(!leaks(text).length, `trace ${traceID}: ${leaks(text).join(', ')}`)
    }
    console.log(`        ${traces.length} traces read`)
  })
}

async function configuration() {
  await check('Grafana takes the generated password only, and the replaced one after a change', async () => {
    expectThat((await grafana('/api/org', 'admin:admin')).status === 401, 'admin/admin works')
    const old = password
    password = (await monitoring(['password', '-New'])).trim()
    expectThat((await grafana('/api/org')).ok, 'the new password does not work')
    expectThat((await grafana('/api/org', `admin:${old}`)).status === 401, 'the old password still works')
  })
  // Serve keeps the browser's Host and Origin. Grafana compares the two once the browser holds a session cookie.
  await check('Grafana signs in under the name Tailscale serves it with', async () => {
    const signIn = (origin: string) =>
      fetch(`${GRAFANA}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Host: 'device.tailnet-test.ts.net:3300', Origin: origin, Cookie: 'grafana_session=x' },
        body: JSON.stringify({ user: 'admin', password }),
      })
    const own = await signIn('https://device.tailnet-test.ts.net:3300')
    expectThat(own.ok, `HTTP ${own.status}`)
    expectThat((await signIn('https://other.example.test')).status === 403, 'a request from another site is not refused')
  })
  await check('a plan shows a changed credential and changes no file', async () => {
    const before = mountedFiles()
    const saved = await monitoring(['configure', '-Name', 'heartbeat-url'], 'https://heartbeat.invalid/x\n')
    expectThat(saved.includes('heartbeat-url saved'), `configure said: ${saved}`)
    expectThat(/Plan: \d+ to add/.test(await monitoring(['plan'])), 'the plan shows no change')
    expectThat(mountedFiles() === before, 'the plan changed a mounted file')
  })
  // The password replaced above is in Grafana's database already; its file follows with this change.
  await check('up replaces only the parts whose credential changed, removes the old files, and converges', async () => {
    const [before, files] = [await containers(), mountedFiles()]
    await monitoring(['up'])
    const states = await docker(['ps', '-a', '--filter', `label=io.vietstar-one.instance=${PREFIX}`, '--format', '{{.Names}}: {{.Status}}'])
    const replaced = (await containers()).split('\n').filter((line) => line && !before.includes(line)).map((line) => line.split(' ')[1]).sort((a, b) => a.localeCompare(b))
    expectThat(replaced.join() === `${PREFIX}-alertmanager,${PREFIX}-grafana`, `replaced: ${replaced.join(', ')}\n${states}\n${(await printed(`${PREFIX}-alertmanager`)).slice(-1500)}`)
    const again = mountedFiles()
    expectThat(again !== files && again.split('\n').length === files.split('\n').length + 1, 'the superseded files are still there')
    expectThat((await monitoring(['plan'])).includes('No changes.'), 'a plan after up shows changes')
  })
  await check('a refused configuration leaves the running stack as it was', async () => {
    const file = join(ROOT, 'infra/config/monitoring/loki/loki.yml')
    const [good, before] = [await Bun.file(file).text(), await containers()]
    await Bun.write(file, `${good}\nnot_a_setting: true\n`)
    const refused = await monitoring(['up']).then(() => '', String).finally(() => Bun.write(file, good))
    expectThat(refused.includes('loki refuses its new configuration'), `up said: ${refused || 'success'}`)
    expectThat((await containers()) === before, 'a container was replaced')
    await docker(['restart', `${PREFIX}-loki`])
    await until('Loki after a restart', 60, async () => (await logs('{role="server"}')).length > 0)
  })
}

async function alerting() {
  const metrics = join(STATE, 'metrics').replaceAll('\\', '/')
  const backup = (result: string) => pwsh(`. ./infra/scripts/lib/private-files.ps1; . ./infra/scripts/lib/backup-metrics.ps1; Write-BackupMetric '${metrics}' ${result}`, ROOT)
  const firing = async (matcher: string) => (await alerts(`alertstate="firing",${matcher}`)).length > 0

  await check('alerts fire: a stopped worker, a stopped Keycloak, a failed backup, a heartbeat nobody receives', async () => {
    await docker(['stop', `${WATCHED}-worker`, `${WATCHED}-keycloak`])
    await backup('')
    const started = Date.now()
    const timed = async (what: string, seconds: number, ask: () => Promise<boolean>) => {
      await until(what, seconds, ask)
      console.log(`        ${what} after ${Math.round((Date.now() - started) / 1000)} s`)
    }
    await Promise.all([
      timed('BackupFailed', 120, () => firing('alertname="BackupFailed"')),
      timed('EndpointDown', 300, () => firing('alertname="EndpointDown",probe="keycloak"')),
      timed('WorkerDown', 360, () => firing('alertname="WorkerDown"')),
      timed('the failed heartbeat', 420, async () => (await query('alertmanager_notifications_failed_total{integration="webhook"} > 0')).length > 0),
    ])
    const known = await docker(['exec', `${PREFIX}-alertmanager`, 'amtool', '--alertmanager.url=http://127.0.0.1:9093', 'alert', 'query'])
    for (const name of ['BackupFailed', 'EndpointDown', 'WorkerDown']) expectThat(known.includes(name), `Alertmanager does not know ${name}`)
    const status = await monitoring(['status'])
    for (const line of ['BackupFailed', 'EndpointDown keycloak', 'WorkerDown']) expectThat(status.includes(`: ${line}`), `status does not show ${line}: ${status}`)
  })
  await check('they recover when the cause is gone', async () => {
    await docker(['start', `${WATCHED}-worker`, `${WATCHED}-keycloak`])
    await backup('-Succeeded')
    await until('recovery', 300, async () => !(await firing('alertname=~"BackupFailed|WorkerDown"')) && !(await firing('alertname="EndpointDown",probe="keycloak"')))
  })
  await check('the applications start and answer without the collector', async () => {
    await docker(['stop', `${PREFIX}-alloy`])
    const server = (await docker(['ps', '--filter', `label=io.vietstar-one.instance=${WATCHED}`, '--filter', 'label=io.vietstar-one.role=server', '--format', '{{.Names}}'])).trim()
    await docker(['restart', server, `${WATCHED}-worker`])
    await until('the server', 120, async () => (await docker(['inspect', '--format', '{{.State.Health.Status}}', server])).trim() === 'healthy')
    const answers = await visit()
    expectThat(answers.search === 200 && answers.catalog === '0' && answers.browserError === 204, JSON.stringify(answers))
    await docker(['start', `${PREFIX}-alloy`])
    await until('metrics of the restarted server', 180, async () => (await query('time() - timestamp(dotnet_process_memory_working_set_bytes{job="vietstar-server"}) < 60')).length > 0)
  })
}

async function lifecycle() {
  // ID and start time: a container that was replaced or restarted differs.
  const watched = async () => {
    const ids = (await docker(['ps', '-aq', '--filter', `label=io.vietstar-one.instance=${WATCHED}`])).split('\n').filter(Boolean)
    return (await docker(['container', 'inspect', '--format', '{{.Id}} {{.State.StartedAt}}', ...ids])).trim().split('\n').sort((a, b) => a.localeCompare(b)).join('\n')
  }
  const parts = async () => (await containers()).split('\n').filter(Boolean).sort((a, b) => a.localeCompare(b)).join('\n')

  await check('stop pauses every part, and start brings the same ones back with their data', async () => {
    const [before, beside, stopped] = [await parts(), await watched(), Math.floor(Date.now() / 1000)]
    await monitoring(['stop'])
    expectThat((await parts()) === '', `still running: ${await parts()}`)
    expectThat(await grafana('/api/health').then(() => false, () => true), 'Grafana still answers')
    await monitoring(['start'])
    const started = Math.floor(Date.now() / 1000)
    expectThat((await parts()) === before, `before:\n${before}\nafter:\n${await parts()}`)
    // Five parts, as in monitoring.ps1 up; a sample from before the stop does not count.
    await until('every part measured again', 180, async () => (await query(`up{job="monitoring"} == 1 and timestamp(up{job="monitoring"}) > ${started}`)).length === 5)
    expectThat((await query(`count_over_time(up{job="monitoring"}[2m] @ ${stopped})`)).length === 5, 'the metrics from before the stop are gone')
    await until('the log line from before the stop', 60, async () => (await logs(`{role="server"} |= "id ${requestId}"`)).length > 0)
    const search = `/api/datasources/proxy/uid/tempo/api/search?q=${encodeURIComponent(`{ span.vietstar.request_id = "${requestId}" }`)}`
    await until('the trace from before the stop', 60, async () => ((await ask<{ traces?: unknown[] }>(search)).traces?.length ?? 0) > 0)
    expectThat((await watched()) === beside, 'a container of the watched stack was replaced or restarted')
  })
}

let answers: Awaited<ReturnType<typeof visit>> = {}
let requestId = ''
await useWatchedEngine()
try {
  await startStranger()
  await monitoring(['up'])
  password = (await monitoring(['password'])).trim()
  answers = await visit()
  requestId = String(answers.leadRequest)
  console.log(`visited: ${JSON.stringify(answers)}`)
  await check('the visit went through every path', async () => {
    const { search, catalog, lead, invalidLead, browserError, browserMetrics, signIn } = answers
    expectThat(search === 200 && catalog === '0' && lead === '0' && invalidLead === '3' && browserError === 204 && browserMetrics === 204 && signIn === 200, JSON.stringify(answers))
  })
  await data()
  await scope()
  await privacy()
  await configuration()
  await alerting()
  await lifecycle()
  await check('no part of the monitoring was killed or restarted itself', async () => {
    const names = (await containers()).split('\n').filter(Boolean).map((line) => line.split(' ')[1])
    const states = await docker(['container', 'inspect', '--format', '{{.Name}} killed={{.State.OOMKilled}} restarts={{.RestartCount}}', ...names])
    const bad = states.split('\n').filter((line) => line && !line.endsWith('killed=false restarts=0'))
    for (const line of bad) console.log(await printed(line.replace(/^\//, '').split(' ')[0]).then((log) => log.slice(-1500)))
    expectThat(!bad.length, bad.join('; '))
  })
} finally {
  await docker(['rm', '-f', STRANGER]).catch(() => '')
  if (process.env.KEEP_MONITORING !== '1') await monitoring(['remove', '-Confirm'])
}
finish()
