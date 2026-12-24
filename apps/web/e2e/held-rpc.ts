import { create, type DescMessage, type DescMethodUnary, type MessageInitShape, toBinary } from '@bufbuild/protobuf'
import type { Page } from '@playwright/test'

/** One frame of a gRPC-Web body: a flag (0 for the message, 0x80 for the trailers), the length and the bytes. */
function frame(flag: number, bytes: Uint8Array): Buffer {
  const head = Buffer.alloc(5)
  head.writeUInt8(flag)
  head.writeUInt32BE(bytes.length, 1)
  return Buffer.concat([head, bytes])
}

const trailers = (status: number) => frame(0x80, Buffer.from(`grpc-status: ${String(status)}\r\n`))
/** `Internal`: a failure the application does not retry by itself. */
const INTERNAL = 13

export interface HeldRpc {
  /** How many requests the page sent. */
  calls: () => number
  /** Lets the requests held so far, and every later one, be answered: with the response, or a failure. */
  release: (outcome?: 'answered' | 'failed') => void
}

/**
 * Answers `method` with synthetic data instead of the server's, but only once the test releases it: a pending screen
 * lasts exactly as long as the test looks at it.
 */
export async function holdRpc<O extends DescMessage>(
  page: Page,
  method: DescMethodUnary<DescMessage, O>,
  response: MessageInitShape<O>,
): Promise<HeldRpc> {
  const body = Buffer.concat([frame(0, toBinary(method.output, create(method.output, response))), trailers(0)])
  let calls = 0
  let failed = false
  let open = (): void => undefined
  const released = new Promise<void>((resolve) => {
    open = resolve
  })
  await page.route(`**/${method.parent.typeName}/${method.name}`, async (route) => {
    calls += 1
    await released
    // A request the page gave up meanwhile has nobody to answer.
    await route.fulfill({ contentType: 'application/grpc-web+proto', body: failed ? trailers(INTERNAL) : body }).catch(() => undefined)
  })
  return {
    calls: () => calls,
    release: (outcome = 'answered') => {
      failed = outcome === 'failed'
      open()
    },
  }
}
