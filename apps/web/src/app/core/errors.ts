import { Code, ConnectError } from '@connectrpc/connect'

export function connectCode(error: unknown): Code | undefined {
  if (error == null) return undefined
  return ConnectError.from(error).code
}

export function hasCode(error: unknown, code: Code): boolean {
  return connectCode(error) === code
}

/** No answer came: the transport keeps the browser's `TypeError` as the cause of an Unknown error. */
const unanswered = (error: unknown) => error instanceof ConnectError && error.cause instanceof TypeError

/**
 * Server messages are short English category strings, so the UI shows a
 * Vietnamese message chosen by status code instead.
 */
export function errorMessage(error: unknown): string {
  switch (connectCode(error)) {
    case Code.Unauthenticated:
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
    case Code.PermissionDenied:
      return 'Bạn không có quyền thực hiện thao tác này.'
    case Code.NotFound:
      return 'Không tìm thấy dữ liệu yêu cầu.'
    case Code.AlreadyExists:
      return 'Dữ liệu này đã tồn tại.'
    case Code.InvalidArgument:
      return 'Dữ liệu không hợp lệ. Vui lòng kiểm tra lại các trường đã nhập.'
    case Code.FailedPrecondition:
      return 'Không thể thực hiện thao tác ở trạng thái hiện tại.'
    case Code.Aborted:
      return 'Dữ liệu vừa được người khác thay đổi. Vui lòng tải lại trang rồi thử lại.'
    case Code.ResourceExhausted:
      return 'Bạn đã thử quá nhiều lần. Vui lòng thử lại sau.'
    case Code.Unavailable:
      return 'Không thể kết nối đến máy chủ. Vui lòng thử lại sau.'
    case Code.DeadlineExceeded:
      return 'Máy chủ phản hồi quá lâu. Vui lòng thử lại.'
    default:
      if (unanswered(error)) return 'Không thể kết nối đến máy chủ. Vui lòng kiểm tra mạng rồi thử lại.'
      return 'Đã xảy ra lỗi không mong muốn. Vui lòng thử lại.'
  }
}

/** Retry only transient failures; never auth, validation or concurrency errors. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  const code = connectCode(error)
  return failureCount < 2 && (code === Code.Unavailable || code === Code.DeadlineExceeded || unanswered(error))
}
