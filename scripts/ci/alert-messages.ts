// Renders the alert messages with the pinned Alertmanager's own template engine (task test:monitoring).
//   bun scripts/ci/alert-messages.ts

import images from '../../infra/config/images.json'

const START = '2026-12-24T11:30:00Z' // 18:30 in Vietnam
const END = '2026-12-24T11:45:00Z'
// The runbook is in the private documentation repository: the message names it and the section of the alert
// (AGENTS.md, Private documentation); a team member finds the file through the map of that repository.
const RUNBOOK = 'Runbook in VietstarCoffee/vietstar-docs: vietstar-docs:monitoring#'

const alert = (status: 'firing' | 'resolved', labels: Record<string, string>, summary?: string) => ({
  status,
  labels,
  annotations: summary === undefined ? {} : { summary },
  startsAt: START,
  endsAt: status === 'firing' ? '0001-01-01T00:00:00Z' : END,
})
const endpoint = (status: 'firing' | 'resolved', probe: string) =>
  alert(status, { alertname: 'EndpointDown', severity: 'critical', probe }, `${probe} has not answered for 2 minutes`)
const active = (summary: string) => `- ${summary}\n  since 24/12/2026 18:30 ICT\n`
const ended = (subject: string) => `- ${subject}\n  at 24/12/2026 18:45 ICT\n`

const many = Array.from({ length: 60 }, (_, i) => endpoint('firing', `probe-${i}`))
const cases = [
  {
    name: 'one firing alert',
    alerts: [endpoint('firing', 'server')],
    expected: `[CRITICAL]\nEndpointDown\n1 active · 0 recovered\n\nFIRING\n${active('server has not answered for 2 minutes')}\n${RUNBOOK}endpointdown`,
  },
  {
    name: 'several firing alerts, markup characters untouched',
    alerts: [endpoint('firing', 'server'), endpoint('firing', '<b>_x_</b> & *y*')],
    expected: `[CRITICAL]\nEndpointDown\n2 active · 0 recovered\n\nFIRING\n${active('server has not answered for 2 minutes')}${active('<b>_x_</b> & *y* has not answered for 2 minutes')}\n${RUNBOOK}endpointdown`,
  },
  {
    name: 'partial recovery',
    alerts: [endpoint('firing', 'server'), endpoint('resolved', 'website'), endpoint('resolved', 'keycloak')],
    expected: `[CRITICAL]\nEndpointDown\n1 active · 2 recovered\n\nFIRING\n${active('server has not answered for 2 minutes')}\nRECOVERED\n${ended('website')}${ended('keycloak')}\n${RUNBOOK}endpointdown`,
  },
  {
    name: 'complete recovery',
    alerts: [endpoint('resolved', 'server')],
    expected: `[RECOVERED]\nEndpointDown\n0 active · 1 recovered\n\nRECOVERED\n${ended('server')}\n${RUNBOOK}endpointdown`,
  },
  {
    name: 'no optional label and no summary',
    alerts: [alert('firing', { alertname: 'EndpointDown' }), alert('resolved', { alertname: 'EndpointDown' })],
    expected: `[ALERT]\nEndpointDown\n1 active · 1 recovered\n\nFIRING\n${active('no description')}\nRECOVERED\n${ended('the stack')}\n${RUNBOOK}endpointdown`,
  },
  {
    name: 'a long group keeps its count and its runbook',
    alerts: many,
    expected: `[CRITICAL]\nEndpointDown\n60 active · 0 recovered\n\nFIRING\n${many.slice(0, 10).map((a) => active(a.annotations.summary ?? '')).join('')}- and more: see Grafana\n\n${RUNBOOK}endpointdown`,
  },
]

const template = await Bun.file(new URL('../../infra/config/monitoring/alertmanager/messages.tmpl', import.meta.url)).text()
const text = '{{ template "vietstar.status" . }}\n{{ template "vietstar.body" . }}'

async function render(alerts: (typeof cases)[number]['alerts']): Promise<string> {
  const common = Object.fromEntries(Object.entries(alerts[0]?.labels ?? {}).filter(([key, value]) => alerts.every((a) => a.labels[key] === value)))
  const data = { status: 'firing', receiver: 'owner', groupLabels: { alertname: 'EndpointDown' }, commonLabels: common, commonAnnotations: {}, alerts }
  const script = 'read -r data; printf %s "$data" >/tmp/data.json; cat >/tmp/messages.tmpl; exec amtool template render --template.glob=/tmp/messages.tmpl --template.data=/tmp/data.json --template.text="$1"'
  const child = Bun.spawn(['docker', 'run', '--rm', '-i', '--network', 'none', '--entrypoint', '/bin/sh', images.alertmanager, '-c', script, 'sh', text], {
    stdin: new Blob([`${JSON.stringify(data)}\n${template}`]),
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const output = await new Response(child.stdout).text()
  if ((await child.exited) !== 0) throw new Error('amtool could not render the message.')
  return output.replaceAll('\r\n', '\n').trimEnd()
}

let failed = 0
for (const { name, alerts, expected } of cases) {
  const actual = await render(alerts)
  const ok = actual === expected && actual.length < 4096
  if (!ok) failed++
  console.log(ok ? `  ok    ${name}` : `  FAIL  ${name}\n--- expected\n${expected}\n--- actual (${actual.length} characters)\n${actual}`)
}
if (failed) process.exit(1)
