import { Code, ConnectError, type StreamRequest, type UnaryRequest } from '@connectrpc/connect'

export interface FailedCall {
  /** The gRPC method: vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts. */
  method: string
  /** The gRPC status by name. */
  status: string
  /** The server's x-request-id, which finds the call in its log and trace; absent when no answer came from it. */
  requestId?: string
}

/** The server's faults, as its own alert counts them, and no answer at all. A refusal or invalid input is an answer. */
const FAILURES = new Set([Code.Internal, Code.Unknown, Code.Unavailable, Code.DataLoss, Code.DeadlineExceeded])

/** What is told of a failed call: never its content or its message. Nothing for the answer of a working server. */
export function failedCall(
  { service, method }: Pick<UnaryRequest | StreamRequest, 'service' | 'method'>,
  error: unknown,
): FailedCall | undefined {
  const { code, metadata } = ConnectError.from(error)
  if (!FAILURES.has(code)) return undefined
  const requestId = metadata.get('x-request-id')
  return { method: `${service.typeName}/${method.name}`, status: Code[code], ...(requestId ? { requestId } : {}) }
}
