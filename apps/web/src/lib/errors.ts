import { Code, ConnectError } from '@connectrpc/connect'

export function connectCode(error: unknown): Code | undefined {
  if (error == null) return undefined
  return ConnectError.from(error).code
}

export function hasCode(error: unknown, code: Code): boolean {
  return connectCode(error) === code
}

export type ErrorMessageKey =
  | 'errors.unauthenticated'
  | 'errors.permissionDenied'
  | 'errors.notFound'
  | 'errors.alreadyExists'
  | 'errors.invalidArgument'
  | 'errors.failedPrecondition'
  | 'errors.aborted'
  | 'errors.resourceExhausted'
  | 'errors.unavailable'
  | 'errors.deadlineExceeded'
  | 'errors.unknown'

/**
 * Server messages are short English category strings, so the UI shows a
 * translated message chosen by status code instead.
 */
export function errorMessageKey(error: unknown): ErrorMessageKey {
  switch (connectCode(error)) {
    case Code.Unauthenticated:
      return 'errors.unauthenticated'
    case Code.PermissionDenied:
      return 'errors.permissionDenied'
    case Code.NotFound:
      return 'errors.notFound'
    case Code.AlreadyExists:
      return 'errors.alreadyExists'
    case Code.InvalidArgument:
      return 'errors.invalidArgument'
    case Code.FailedPrecondition:
      return 'errors.failedPrecondition'
    case Code.Aborted:
      return 'errors.aborted'
    case Code.ResourceExhausted:
      return 'errors.resourceExhausted'
    case Code.Unavailable:
      return 'errors.unavailable'
    case Code.DeadlineExceeded:
      return 'errors.deadlineExceeded'
    default:
      return 'errors.unknown'
  }
}

/** Retry only transient failures; never auth, validation or concurrency errors. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  const code = connectCode(error)
  return failureCount < 2 && (code === Code.Unavailable || code === Code.DeadlineExceeded)
}
