// Sends alerts through the pinned Alertmanager with the configuration monitoring.ps1 generates, to stand-ins for
// Telegram, a mail server and the heartbeat service on a network without internet (the monitoring-live job).
//   bun scripts/ci/alert-delivery.ts
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import images from '../../infra/config/images.json'
import { check, docker, finish, pwsh, until } from './live'

const NAME = `vietstar-alert-delivery-${process.pid}`
const ROOT = resolve(import.meta.dir, '../..')

interface Received {
  channel: 'telegram' | 'mail' | 'heartbeat'
  refused?: boolean
  path?: string
  text: string
}

// Runs in the receiver's container: prints every message as one JSON line; /refuse and /accept switch Telegram.
const RECEIVER = String.raw`
let refuse = false
const print = (value) => console.log(JSON.stringify(value))
Bun.serve({ port: 80, async fetch(request) {
  const { pathname: path } = new URL(request.url)
  if (path === '/refuse' || path === '/accept') { refuse = path === '/refuse'; return new Response('ok') }
  if (!path.endsWith('/sendMessage')) { print({ channel: 'heartbeat', path, text: '' }); return new Response('ok') }
  print({ channel: 'telegram', refused: refuse, path, text: (await request.json()).text })
  if (refuse) return Response.json({ ok: false, error_code: 502, description: 'Bad Gateway' }, { status: 502 })
  return Response.json({ ok: true, result: { message_id: 1, date: 1, chat: { id: -1, type: 'private' } } })
} })
Bun.listen({ hostname: '0.0.0.0', port: 25, socket: {
  open(socket) { socket.data = { mail: null }; socket.write('220 receiver ESMTP\r\n') },
  data(socket, bytes) {
    if (socket.data.mail !== null) {
      socket.data.mail += bytes.toString()
      if (!socket.data.mail.includes('\r\n.\r\n')) return
      print({ channel: 'mail', text: socket.data.mail }); socket.data.mail = null; socket.write('250 ok\r\n'); return
    }
    for (const line of bytes.toString().split('\r\n').filter(Boolean)) {
      if (line === 'DATA') { socket.data.mail = ''; socket.write('354 go\r\n') }
      else if (line === 'QUIT') { socket.write('221 bye\r\n'); socket.end() }
      else socket.write('250 ok\r\n')
    }
  },
} })
`

// The generated configuration; only the addresses, the mail server's TLS and the waiting times differ.
const CONFIGURE = `. ./infra/scripts/lib/alertmanager.ps1
$smtp = [UriBuilder]::new('smtp', 'receiver', 587); $smtp.UserName = 'alerts%40example.test'; $smtp.Password = 'x'
$config = New-AlertmanagerConfig @{ telegramChatId = '-1'; emailTo = 'owner@example.test' } @{
  telegramToken = '1:synthetic'; smtpUrl = $smtp.Uri.AbsoluteUri; heartbeatUrl = 'https://heartbeat.example.test/x' } TEST | ConvertFrom-Json -AsHashtable
$config.receivers[0].telegram_configs[0].api_url = 'http://receiver'
$mail = $config.receivers[0].email_configs[0]
$mail.smarthost = 'receiver:25'; $mail.require_tls = $false; $mail.Remove('auth_username'); $mail.Remove('auth_password_file')
$config.route.group_wait = '1s'; $config.route.group_interval = '4s'
$config | ConvertTo-Json -Depth 10`

const received = async (): Promise<Received[]> =>
  (await docker(['logs', `${NAME}-receiver`]))
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Received)

const telegram = async (...parts: string[]) =>
  (await received()).filter((m) => m.channel === 'telegram' && !m.refused && parts.every((part) => m.text.includes(part)))

const time = (offsetSeconds: number) => `${new Date(Date.now() + offsetSeconds * 1000).toISOString().slice(0, 19)}Z`
const started = time(0)

async function alert(name: string, labels: string[], summary: string, ended = false) {
  const times = [`--start=${started}`, `--end=${time(ended ? 0 : 3600)}`]
  await docker(['exec', `${NAME}-alertmanager`, 'amtool', '--alertmanager.url=http://127.0.0.1:9093', 'alert', 'add', name, ...labels, `--annotation=summary="${summary}"`, ...times])
}
const endpoint = (probe: string, ended = false) => alert('EndpointDown', ['severity=critical', `probe=${probe}`], `${probe} has not <b>answered</b>`, ended)
const receiverSwitch = (path: string) => docker(['exec', `${NAME}-receiver`, 'bun', '-e', `await fetch('http://127.0.0.1/${path}')`])

async function failedDeliveries(): Promise<number> {
  const metrics = await docker(['exec', `${NAME}-alertmanager`, 'wget', '-qO-', 'http://127.0.0.1:9093/metrics'])
  return metrics
    .split('\n')
    .filter((line) => line.startsWith('alertmanager_notifications_failed_total{') && line.includes('"telegram"'))
    .reduce((sum, line) => sum + Number(line.split(' ').at(-1)), 0)
}

// Credentials come as files; the network has no way out, so nothing can reach a real service.
async function start(directory: string) {
  const mount = directory.replaceAll('\\', '/')
  await Bun.write(join(directory, 'receiver.ts'), RECEIVER)
  await Bun.write(join(directory, 'etc/alertmanager.json'), await pwsh(CONFIGURE, ROOT))
  await Bun.write(join(directory, 'etc/messages.tmpl'), Bun.file(join(ROOT, 'infra/config/monitoring/alertmanager/messages.tmpl')))
  await Bun.write(join(directory, 'secrets/telegram_token'), '1:synthetic\n')
  await Bun.write(join(directory, 'secrets/heartbeat_url'), 'http://receiver/heartbeat\n')
  if (process.platform !== 'win32') await Bun.$`chmod -R a+rX ${directory}`.quiet()
  await docker(['network', 'create', '--internal', NAME])
  await docker(['run', '-d', '--name', `${NAME}-receiver`, '--memory', '128m', '--network', NAME, '--network-alias', 'receiver', '-v', `${mount}/receiver.ts:/receiver.ts:ro`, images.bun, 'bun', '/receiver.ts'])
  await docker([
    ...['run', '-d', '--name', `${NAME}-alertmanager`, '--memory', '96m', '--network', NAME],
    ...['-v', `${mount}/etc:/etc/monitoring:ro`, '-v', `${mount}/secrets:/run/secrets:ro`, images.alertmanager],
    ...['--config.file=/etc/monitoring/alertmanager.json', '--storage.path=/tmp', '--cluster.listen-address='],
  ])
  await until('Alertmanager', 30, () => docker(['exec', `${NAME}-alertmanager`, 'wget', '-qO-', 'http://127.0.0.1:9093/-/ready']).catch(() => ''))
}

async function run(directory: string) {
  await check('several alerts of one name arrive as one message, on both channels', async () => {
    await Promise.all(['server', 'website', 'keycloak'].map((probe) => endpoint(probe)))
    await until('the message', 20, async () => (await telegram('[CRITICAL]', '3 active · 0 recovered', 'server has not <b>answered</b>')).length > 0)
    await until('the mail', 20, async () => (await received()).some((m) => m.channel === 'mail' && m.text.includes('_EndpointDown,_3_active_')))
  })
  await check('a partial recovery says what is still down', async () => {
    await endpoint('website', true)
    await until('the message', 20, async () => (await telegram('[CRITICAL]', '2 active · 1 recovered', 'RECOVERED\n- website')).length > 0)
  })
  await check('a complete recovery is announced as one', async () => {
    await Promise.all(['server', 'keycloak'].map((probe) => endpoint(probe, true)))
    await until('the message', 20, async () => (await telegram('[RECOVERED]', '0 active')).length > 0)
  })
  await check('the worse alert mutes the lesser one', async () => {
    await alert('OutboxStuck', ['severity=critical'], 'stuck')
    await alert('OutboxBacklogGrowing', ['severity=warning'], 'growing')
    await until('the message', 20, async () => (await telegram('OutboxStuck')).length > 0)
    await Bun.sleep(3000) // Longer than group_wait: a message for the muted alert would be here.
    if ((await telegram('OutboxBacklogGrowing')).length) throw new Error('OutboxBacklogGrowing was sent')
  })
  await check('the watchdog goes to the heartbeat only', async () => {
    await alert('Watchdog', ['severity=none'], 'works')
    await until('the heartbeat', 20, async () => (await received()).some((m) => m.channel === 'heartbeat'))
    if ((await telegram('Watchdog')).length) throw new Error('Watchdog was sent to a person')
  })
  await check('a refused message is counted, and arrives later with a replaced token', async () => {
    await receiverSwitch('refuse')
    await alert('DiskFull', ['severity=critical', 'mountpoint=/x'], 'full')
    await until('the failure', 60, async () => (await failedDeliveries()) > 0)
    await Bun.write(join(directory, 'secrets/telegram_token'), '1:replaced\n')
    await receiverSwitch('accept')
    await until('the message', 60, async () => (await telegram('DiskFull')).some((m) => m.path?.startsWith('/bot1:replaced/')))
  })
  await check('no credential reaches the log of Alertmanager', async () => {
    const log = await docker(['logs', `${NAME}-alertmanager`])
    if (/1:(?:synthetic|replaced)/.test(log)) throw new Error('the token is in the log')
  })
}

const directory = mkdtempSync(join(process.env.RUNNER_TEMP ?? process.env.TMPDIR ?? '.', 'alert-delivery-'))
try {
  await start(directory)
  await run(directory)
} finally {
  await docker(['rm', '-f', `${NAME}-receiver`, `${NAME}-alertmanager`]).catch(() => '')
  await docker(['network', 'rm', NAME]).catch(() => '')
  rmSync(directory, { recursive: true, force: true })
}
finish()
