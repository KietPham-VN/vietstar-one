// Upstream stand-in that fails on request, for the fallback test (edge-fallback.tests.ps1). A plain TCP server, so it
// can break an answer at any point. The last part of the path says how it answers:
//
//   hang          accepts the request and never answers
//   slow          sends its headers after 3 s        boundary    after 28 s, just inside the renderer's 30 s
//   no-body       sends 200 and its headers, then disconnects
//   partial       sends 200 and half a page, more than Caddy holds back, then disconnects
//   dropped       disconnects without an answer
//   dropped-once  the same for the first request, then answers
//   own-<status>  answers that status with a page of its own
//   redirect      redirects to a sign-in address with one-time values
//   anything else 200 with a small page
//
// It stops listening (connections are refused) while the file /test/down-$SERVICE exists. Every request is logged, so
// the test can count how often one was sent.
import { existsSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'

const service = process.env.SERVICE ?? 'unknown'
const port = Number(process.env.PORT)
let droppedOnce = false

function answer(socket: Socket, status: number, body: string, headers = '') {
  socket.end(`HTTP/1.1 ${status} Stand-in\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${body.length}\r\nConnection: close\r\n${headers}\r\n${body}`)
}

function serve(socket: Socket, line: string) {
  const [method, address = '/'] = line.split(' ')
  console.log(`${service} ${method} ${address}`)
  const name = address.split('?')[0]!.split('/').at(-1)!
  const body = method === 'HEAD' ? '' : `<p>${service} ${name}</p>`
  const cut = 'HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: 200000\r\n\r\n'
  if (name === 'hang') return
  if (name === 'slow') return void setTimeout(() => answer(socket, 200, body), 3000)
  if (name === 'boundary') return void setTimeout(() => answer(socket, 200, body), 28_000)
  if (name === 'no-body') return void socket.end(cut)
  if (name === 'partial') return void socket.end(`${cut}${'half a page '.repeat(8000)}`)
  if (name === 'dropped') return void socket.destroy()
  if (name === 'dropped-once' && !droppedOnce) {
    droppedOnce = true
    return void socket.destroy()
  }
  if (name === 'redirect') return answer(socket, 302, '', 'Location: /auth/realms/vietstar/login?state=ONE-TIME\r\n')
  answer(socket, Number(/^own-(\d{3})$/.exec(name)?.[1] ?? 200), body)
}

const server = createServer((socket) => {
  let head = ''
  let served = false
  socket.on('error', () => {})
  socket.on('data', (data) => {
    head += data.toString('latin1')
    if (served || !head.includes('\r\n\r\n')) return
    served = true
    serve(socket, head.slice(0, head.indexOf('\r\n')).replace(/ HTTP\/1\.1$/, ''))
  })
})
const listen = () => server.listen(port, '0.0.0.0', () => console.log(`${service} listening`))
let down = false
setInterval(() => {
  const wanted = existsSync(`/test/down-${service}`)
  if (wanted === down) return
  down = wanted
  if (down) server.close(() => console.log(`${service} closed`))
  else listen()
}, 100)
listen()
