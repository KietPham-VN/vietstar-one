// Sends every request of the JSON file $REQUESTS at the same time and prints one JSON object: name -> what arrived
// (edge-fallback.tests.ps1). A request: { path, method?, headers?, port?, timeout? }. An answer: status, headers, body,
// ms until it ended, and `ended`: complete, cut (the connection broke during the body), closed (it broke before any
// answer) or none (no answer in time).
const target = process.env.TARGET!
const requests: Record<string, { path: string; method?: string; headers?: Record<string, string>; port?: number; timeout?: number }> =
  await Bun.file(process.env.REQUESTS!).json()

// For the test that has to act while a request is under way.
console.error('sending')
const answers = await Promise.all(
  Object.entries(requests).map(async ([name, { path, method = 'GET', headers = {}, port = 8080, timeout = 45_000 }]) => {
    const started = performance.now()
    const answer = { status: 0, headers: {} as Record<string, string>, body: '', ended: 'none', ms: 0 }
    try {
      const response = await fetch(`http://${target}:${port}${path}`, {
        method,
        headers: { Host: process.env.HOST!, ...headers },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeout),
        body: ['POST', 'PUT', 'PATCH'].includes(method) ? new Uint8Array(5) : undefined,
      })
      answer.status = response.status
      answer.headers = Object.fromEntries(response.headers)
      answer.ended = 'cut'
      const decoder = new TextDecoder()
      for await (const part of response.body ?? []) answer.body += decoder.decode(part as Uint8Array, { stream: true })
      answer.ended = 'complete'
    } catch (error) {
      // What arrived before the failure is the result.
      if (!answer.status && !(error instanceof DOMException && error.name === 'TimeoutError')) answer.ended = 'closed'
    }
    answer.ms = Math.round(performance.now() - started)
    return [name, answer] as const
  }),
)
// ASCII only: PowerShell reads a container's output in the console's code page.
const escape = (character: string) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
console.log(JSON.stringify(Object.fromEntries(answers)).replace(/[\u0080-\uffff]/g, escape))
