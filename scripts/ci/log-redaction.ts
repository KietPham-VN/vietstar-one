// Runs log lines through the collector's own redaction (infra/config/monitoring/alloy/monitoring.alloy), as an edge
// from before it left these fields out itself writes them, and looks for what must be gone (task test:monitoring).
//   bun scripts/ci/log-redaction.ts
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import images from '../../infra/config/images.json'
import { check, docker, finish, printed, until } from './live'

const NAME = `vietstar-log-redaction-${process.pid}`
const entry = (id: string, logger: string, message: string) => ({
  level: 'info',
  logger,
  msg: message,
  request: {
    remote_ip: '203.0.113.7',
    client_ip: '203.0.113.7',
    method: 'POST',
    uri: `/${id}?q=gone-search`,
    headers: {
      'X-Vietstar-Csrf': ['gone-csrf'],
      'Sec-Ch-Ua': [String.raw`"gone-browser";v="1", "a}b{c]"`],
      'User-Agent': ['Mozilla/5.0 [FBAN/FBIOS;FBAV/1;] {gone-agent}'],
      Forwarded: ['for="[2001:db8::17]";by=gone-proxy', 'for=gone-second'],
      'X-Unknown-Tomorrow': ['gone-unknown'],
    },
  },
  resp_headers: { Location: ['https://site.example.test/api/auth/callback?code=gone-code&state=gone-state'], 'X-Request-Id': ['kept-request'] },
  status: 302,
})
const LINES = [entry('kept-access', 'http.log.access.log0', 'handled request'), entry('kept-failed', 'http.log.error.log0', 'dial tcp: refused')]
// One made-up value for each of the other stages. The first stands for a connection string of any kind.
const CREDENTIALS = [
  '2026-01-01 00:00:00,000 WARN  [org.keycloak.events] (executor-1) kept-credentials',
  'type="LOGIN_ERROR", ipAddress="gone-address", username="gone-username", auth_username="gone-account", identity_provider_identity="gone-identity",',
  'any-scheme://kept-user:gone-url@kept-host/ Bearer gone-bearer eyJnone.gone-payload.gone-signature password=gone-password token: gone-token gone-mail@example.test',
].join(' ')

/** The collector's redaction between a file and its own output, in place of Docker and Loki. */
async function configuration(): Promise<string> {
  const text = await Bun.file(resolve(import.meta.dir, '../../infra/config/monitoring/alloy/monitoring.alloy')).text()
  const redaction = /^loki\.process "redact" \{\n[\s\S]*?^\}\n/m.exec(text.replaceAll('\r\n', '\n'))?.[0]
  if (!redaction?.includes('loki.write.store.receiver')) throw new Error('monitoring.alloy has no loki.process "redact"')
  return `loki.source.file "lines" {
  targets = [{ __path__ = "/etc/check/lines.log" }]
  forward_to = [loki.process.redact.receiver]
}
loki.echo "out" { }
${redaction.replace('loki.write.store.receiver', 'loki.echo.out.receiver')}`
}

const directory = mkdtempSync(join(tmpdir(), 'log-redaction-'))
try {
  await Bun.write(join(directory, 'config.alloy'), await configuration())
  await Bun.write(join(directory, 'lines.log'), [...LINES.map((line) => JSON.stringify(line)), CREDENTIALS, ''].join('\n'))
  if (process.platform !== 'win32') await Bun.$`chmod -R a+rX ${directory}`.quiet()
  await docker([
    ...['run', '-d', '--name', NAME, '--memory', '256m', '--network', 'none', '-v', `${directory.replaceAll('\\', '/')}:/etc/check:ro`],
    ...[images.alloy, 'run', '--stability.level=experimental', '--storage.path=/tmp/alloy', '/etc/check/config.alloy'],
  ])
  await check('the collector removes request headers, query strings and credentials, and keeps the rest of the line', async () => {
    const output = await until('every line', 45, async () => {
      const text = await printed(NAME)
      return text.includes('/kept-access') && text.includes('/kept-failed') && text.includes('kept-credentials') && text
    })
    const found = [...new Set(output.match(/gone-[a-z]+|203\.0\.113\.7|2001:db8/g))]
    if (found.length) throw new Error(`still there: ${found.join(', ')}`)
    for (const { request, msg } of LINES) {
      const line = output.split('\n').find((text) => text.includes(request.uri.split('?')[0])) ?? ''
      for (const kept of [msg, '/api/auth/callback?[removed]', 'kept-request', '302']) if (!line.includes(kept)) throw new Error(`${msg}: lost ${kept}`)
    }
  })
} finally {
  await docker(['rm', '-f', '-v', NAME]).catch(() => '')
  rmSync(directory, { recursive: true, force: true })
}
finish()
