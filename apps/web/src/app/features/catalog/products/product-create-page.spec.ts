import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import { currentUser, fieldByLabel, findBy, PRELOAD_TIMEOUT_MS, preloadApp, renderApp, type } from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

describe('new product slug suggestion', () => {
  it('follows the name from the same input event (a pasted or autofilled name too)', async () => {
    const app = await renderApp('/admin/products/new', (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser([P.productsRead, P.productsCreate]) })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    const name = () => fieldByLabel(app.root, /^Tên sản phẩm/) as HTMLInputElement
    const slug = () => fieldByLabel(app.root, /^Đường dẫn \(slug\)/) as HTMLInputElement
    await findBy(app, () => {
      expect(name()).toBeTruthy()
    })

    await type(app, name(), 'Máy xay EK43')
    expect(slug().value).toBe('may-xay-ek43')
    await type(app, name(), 'Máy xay EK43 Pro')
    expect(slug().value).toBe('may-xay-ek43-pro')

    // Once the slug is edited by hand, the name no longer changes it.
    await type(app, slug(), 'ek43')
    await type(app, name(), 'Máy xay khác')
    expect(slug().value).toBe('ek43')
  })
})
