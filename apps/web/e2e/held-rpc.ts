import {
  create,
  type DescMessage,
  type DescMethodUnary,
  fromBinary,
  type MessageInitShape,
  type MessageShape,
  toBinary,
} from '@bufbuild/protobuf'
import { expect, type Page } from '@playwright/test'

/** One frame of a gRPC-Web body: a flag (0 for the message, 0x80 for the trailers), the length and the bytes. */
export function frame(flag: number, bytes: Uint8Array): Buffer {
  const head = Buffer.alloc(5)
  head.writeUInt8(flag)
  head.writeUInt32BE(bytes.length, 1)
  return Buffer.concat([head, bytes])
}

const trailers = (status: number) => frame(0x80, Buffer.from(`grpc-status: ${String(status)}\r\n`))
/** `Internal`: a failure the application does not retry by itself. */
const INTERNAL = 13

const message = <O extends DescMessage>(schema: O, response: MessageInitShape<O>) =>
  Buffer.concat([frame(0, toBinary(schema, create(schema, response))), trailers(0)])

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
  const body = message(method.output, response)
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

/** One request the page sent, unanswered until the test answers it. */
export interface HeldCall<I extends DescMessage, O extends DescMessage> {
  request: MessageShape<I>
  /** Whether the answer had somebody to reach: not when the page had given the request up. */
  answer: (response: MessageInitShape<O>) => Promise<boolean>
  /** Refuses it, by default with a failure the application does not retry by itself. */
  refuse: (status?: number) => Promise<boolean>
  /** The browser's error once the page gave the request up, by a cancellation or by its own deadline. */
  failure: () => string | undefined
}

/** Like `holdRpc`, but every request is held and answered on its own, so a test decides their order. */
export async function holdCalls<I extends DescMessage, O extends DescMessage>(
  page: Page,
  method: DescMethodUnary<I, O>,
): Promise<HeldCall<I, O>[]> {
  const calls: HeldCall<I, O>[] = []
  await page.route(`**/${method.parent.typeName}/${method.name}`, (route) => {
    // Answering a request the page gave up meanwhile raises no error by itself, so its caller is told.
    const send = async (body: Buffer) => {
      const taken = await route.fulfill({ contentType: 'application/grpc-web+proto', body }).then(
        () => true,
        () => false,
      )
      return taken && !route.request().failure()
    }
    calls.push({
      // After the flag and the length of its one frame.
      request: fromBinary(method.input, route.request().postDataBuffer()?.subarray(5) ?? new Uint8Array()),
      answer: (response) => send(message(method.output, response)),
      refuse: (status = INTERNAL) => send(trailers(status)),
      failure: () => route.request().failure()?.errorText,
    })
  })
  return calls
}

/** The `index`-th request, once the page has sent it and no other. */
export async function call<T>(calls: readonly T[], index: number): Promise<T> {
  await expect.poll(() => calls.length).toBe(index + 1)
  const found = calls[index]
  if (!found) throw new Error('no such request')
  return found
}
