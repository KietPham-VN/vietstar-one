// Serves the built website for the public Playwright specs
// (e2e/playwright.public.config.ts starts it): the rendering server and the
// stub catalog behind one origin, like production behind its reverse proxy.
// Needs `bun run build` first. Runs until stopped.
import { startFrontProxy, startPublicStack } from './public-stack.ts'

const port = Number(process.env.E2E_PUBLIC_PORT ?? '4280')
const stack = await startPublicStack({ port: port + 1, publicUrl: `http://127.0.0.1:${String(port)}` })
const proxy = await startFrontProxy(port, stack.base, stack.backend.url)
console.log(`Public website on http://127.0.0.1:${String(port)}`)

const stop = () => {
  proxy.close()
  void stack.stop().then(() => process.exit(0))
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
