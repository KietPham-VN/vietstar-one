import { create } from '@bufbuild/protobuf'
import { createRouterTransport } from '@connectrpc/connect'
import { TransportProvider } from '@connectrpc/connect-query'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { ProductSchema } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { describe, expect, it } from 'vitest'
import { vi as viText } from '../../../../i18n/vi'
import { createAppInterceptors, UPLOAD_TIMEOUT_MS } from '../../../../lib/transport'
import { UploadForm } from './upload-form'

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

/** A photograph whose bytes are only available once `read.resolve` is called. */
function slowFile(read: Promise<ArrayBuffer>, size = 2.5 * 1024 * 1024) {
  const file = new File([new Uint8Array(16)], 'grinder.png', { type: 'image/png' })
  Object.defineProperty(file, 'size', { value: size })
  Object.defineProperty(file, 'arrayBuffer', { value: () => read })
  return file
}

function setup() {
  const calls: Array<{ timeoutMs: number | undefined; idempotencyKey: string }> = []
  const transport = createRouterTransport(
    (router) => {
      router.service(ProductService, {
        uploadProductImage: (req, ctx) => {
          calls.push({ timeoutMs: ctx.timeoutMs(), idempotencyKey: req.idempotencyKey })
          return { product: create(ProductSchema, { id: 'p-1', version: 2n }) }
        },
      })
    },
    { transport: { interceptors: createAppInterceptors(() => {}), defaultTimeoutMs: 15_000 } },
  )
  const product = create(ProductSchema, { id: 'p-1', version: 1n })
  render(
    <TransportProvider transport={transport}>
      <QueryClientProvider client={new QueryClient()}>
        <UploadForm product={product} />
      </QueryClientProvider>
    </TransportProvider>,
  )
  return { calls }
}

describe('UploadForm', () => {
  it('uploads once even when submitted again while the file is still being read', async () => {
    const { calls } = setup()
    const read = deferred<ArrayBuffer>()
    fireEvent.change(screen.getByLabelText(new RegExp(viText.catalog.photos.chooseFile)), { target: { files: [slowFile(read.promise)] } })
    expect(screen.getByText(/grinder\.png \(2,5\sMB\)/)).toBeInTheDocument()

    const form = screen.getByRole('button', { name: viText.catalog.photos.upload }).closest('form')!
    fireEvent.submit(form)
    fireEvent.submit(form)
    fireEvent.submit(form)

    // In progress: an announced, indeterminate status with the file and its size.
    expect(screen.getByRole('status')).toHaveTextContent(/Đang tải lên grinder\.png \(2,5\sMB\)/)
    expect(screen.getByRole('button', { name: viText.catalog.photos.uploading })).toBeDisabled()

    await act(async () => read.resolve(new ArrayBuffer(16)))
    expect(await screen.findByRole('button', { name: viText.catalog.photos.upload })).toBeInTheDocument()
    expect(calls).toHaveLength(1)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('gives the upload its own deadline instead of the 15 s default', async () => {
    const { calls } = setup()
    const read = deferred<ArrayBuffer>()
    fireEvent.change(screen.getByLabelText(new RegExp(viText.catalog.photos.chooseFile)), { target: { files: [slowFile(read.promise)] } })
    fireEvent.click(screen.getByRole('button', { name: viText.catalog.photos.upload }))
    await act(async () => read.resolve(new ArrayBuffer(16)))
    await screen.findByRole('button', { name: viText.catalog.photos.upload })

    expect(calls).toHaveLength(1)
    // Remaining time when the handler runs: just under the configured deadline.
    expect(calls[0].timeoutMs).toBeGreaterThan(UPLOAD_TIMEOUT_MS - 5_000)
    expect(calls[0].timeoutMs).toBeLessThanOrEqual(UPLOAD_TIMEOUT_MS)
  })
})
