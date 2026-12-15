import { create } from '@bufbuild/protobuf'
import { provideZonelessChangeDetection } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { createRouterTransport } from '@connectrpc/connect'
import { ProductSchema } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { describe, expect, it } from 'vitest'
import { byText, fieldByLabel } from '../../../../testing/render-app'
import { API_TRANSPORT } from '../../../core/api/api-transport'
import { CsrfToken } from '../../../core/api/csrf'
import { createAppInterceptors, UPLOAD_TIMEOUT_MS } from '../../../core/api/transport'
import { provideZorro } from '../../../core/ui-config/zorro'
import { PhotoUploadForm } from './product-photos'

// Ported from 213da57:apps/web/src/features/catalog/admin/photos/product-photos.test.tsx.

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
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

async function setup() {
  const calls: { timeoutMs: number | undefined; idempotencyKey: string }[] = []
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideZorro(),
      {
        provide: API_TRANSPORT,
        useValue: createRouterTransport(
          (router) => {
            router.service(ProductService, {
              uploadProductImage: (req, ctx) => {
                calls.push({ timeoutMs: ctx.timeoutMs(), idempotencyKey: req.idempotencyKey })
                return { product: create(ProductSchema, { id: 'p-1', version: 2n }) }
              },
            })
          },
          {
            transport: {
              interceptors: createAppInterceptors(new CsrfToken(), { unauthenticated: () => undefined, used: () => undefined }),
              defaultTimeoutMs: 15_000,
            },
          },
        ),
      },
    ],
  })
  const fixture = TestBed.createComponent(PhotoUploadForm)
  fixture.componentRef.setInput('product', create(ProductSchema, { id: 'p-1', version: 1n }))
  await fixture.whenStable()
  const root = fixture.nativeElement as HTMLElement
  const stable = () => fixture.whenStable()
  const choose = async (file: File) => {
    const input = fieldByLabel(root, /^Tệp ảnh/) as HTMLInputElement
    Object.defineProperty(input, 'files', {
      value: { item: (index: number) => (index === 0 ? file : null), length: 1 },
      configurable: true,
    })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await stable()
  }
  const submitButton = () => root.querySelector<HTMLButtonElement>('button[type="submit"]')
  const status = () => root.querySelector('[role="status"]')
  return { calls, root, stable, choose, submitButton, status }
}

describe('PhotoUploadForm', () => {
  it('asks for a file on submit and rejects an unsupported one as soon as it is chosen', async () => {
    const view = await setup()
    const file = () => fieldByLabel(view.root, /^Tệp ảnh/)
    const error = () => view.root.querySelector('#photo-file-error')?.textContent
    expect(error()).toBeUndefined()
    view.submitButton()?.click()
    await view.stable()
    expect(error()).toBe('Vui lòng chọn một tệp ảnh.')
    expect(file().getAttribute('aria-describedby')).toBe('photo-file-error')

    await view.choose(new File([new Uint8Array(4)], 'anim.gif', { type: 'image/gif' }))
    expect(error()).toBe('Chỉ nhận ảnh JPEG, PNG hoặc WebP.')
    view.submitButton()?.click()
    await view.stable()
    expect(view.calls).toHaveLength(0)
  })

  it('uploads once even when submitted again while the file is still being read', async () => {
    const view = await setup()
    const read = deferred<ArrayBuffer>()
    await view.choose(slowFile(read.promise))
    expect(view.root.textContent).toMatch(/grinder\.png \(2,5\sMB\)/)
    expect(fieldByLabel(view.root, /^Mô tả ảnh/).getAttribute('maxlength')).toBe('200')

    const form = view.submitButton()?.closest('form')
    if (!form) throw new Error('no form')
    for (let i = 0; i < 3; i++) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await view.stable()

    // In progress: an announced status with the file and its size.
    expect(view.status()?.textContent).toMatch(/Đang tải lên grinder\.png \(2,5\sMB\)/)
    expect(byText(view.root, 'button', 'Đang tải ảnh…').hasAttribute('disabled')).toBe(true)

    read.resolve(new ArrayBuffer(16))
    await expect
      .poll(async () => {
        await view.stable()
        return view.submitButton()?.textContent.trim()
      })
      .toBe('Tải ảnh lên')
    expect(view.calls).toHaveLength(1)
    expect(view.status()?.textContent.trim()).toBe('')
  })

  it('gives the upload its own deadline instead of the 15 s default', async () => {
    const view = await setup()
    const read = deferred<ArrayBuffer>()
    await view.choose(slowFile(read.promise))
    view.submitButton()?.click()
    read.resolve(new ArrayBuffer(16))
    await expect
      .poll(async () => {
        await view.stable()
        return view.calls.length
      })
      .toBe(1)

    // Remaining time when the handler runs: just under the configured deadline.
    expect(view.calls[0]?.timeoutMs).toBeGreaterThan(UPLOAD_TIMEOUT_MS - 5_000)
    expect(view.calls[0]?.timeoutMs).toBeLessThanOrEqual(UPLOAD_TIMEOUT_MS)
  })
})
