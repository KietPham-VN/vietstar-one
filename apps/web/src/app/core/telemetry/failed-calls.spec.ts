import { Code, ConnectError } from '@connectrpc/connect'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { describe, expect, it } from 'vitest'
import { failedCall } from './failed-calls'

const NAME = 'vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts'
const REQUEST = { service: PublicCatalogService, method: PublicCatalogService.method.listPublishedProducts }

describe('failed calls', () => {
  it.each([Code.Internal, Code.Unknown, Code.Unavailable, Code.DataLoss, Code.DeadlineExceeded])(
    'are told with their status (%i) and the request ID, never the message',
    (code) => {
      const error = new ConnectError('search 0912345678 failed', code, { 'x-request-id': 'id-1', 'x-other': 'private' })
      expect(failedCall(REQUEST, error)).toEqual({ method: NAME, status: Code[code], requestId: 'id-1' })
    },
  )

  it('have no request ID when the server was never reached', () => {
    expect(failedCall(REQUEST, ConnectError.from(new TypeError('Failed to fetch')))).toEqual({ method: NAME, status: 'Unknown' })
  })

  it.each([Code.Canceled, Code.InvalidArgument, Code.NotFound, Code.PermissionDenied, Code.Unauthenticated, Code.Aborted])(
    'are not the answers of a working server (%i)',
    (code) => {
      expect(failedCall(REQUEST, new ConnectError('no', code))).toBeUndefined()
    },
  )
})
