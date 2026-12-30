// A stand-in for the API's public catalog over gRPC-Web, for the
// server-rendering smoke test (scripts/ssr-smoke.ts). It records the request
// headers it receives, so the test can check that no visitor cookie is
// forwarded. Bundled with esbuild before use: the generated clients contain
// TypeScript enums, which Node cannot run directly.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { create } from '@bufbuild/protobuf'
import { Code, ConnectError, type ConnectRouter, type HandlerContext } from '@connectrpc/connect'
import { connectNodeAdapter } from '@connectrpc/connect-node'
import {
  ProductCategory,
  ProductCondition,
  ProductSchema,
  ProductStatus,
  type ProductSummary,
  ProductSummarySchema,
  SiteContactSchema,
} from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'

export interface StubBackend {
  url: string
  headers: IncomingHttpHeaders[]
  /** Makes every call fail with Unavailable, as when the database is down. */
  fail: (failing: boolean) => void
  /**
   * The catalog revision the renderer's page cache reads (/internal/catalog-revision). Without one, the default, the
   * endpoint is missing and every request renders again.
   */
  revision: (value: string | undefined) => void
  close: () => Promise<void>
}

const image = {
  id: '0190a000-0000-7000-8000-000000000001',
  position: 0,
  altText: 'Mặt trước "EK43"',
  width: 1600,
  height: 1200,
  displayUrl: '/media/catalog/0190a000-0000-7000-8000-000000000001/display',
  thumbnailUrl: '/media/catalog/0190a000-0000-7000-8000-000000000001/thumbnail',
}

const product = create(ProductSchema, {
  id: '0190a000-0000-7000-8000-0000000000aa',
  slug: 'may-xay-mahlkonig-ek43',
  name: 'Máy xay Mahlkönig EK43',
  brand: 'Mahlkönig',
  model: 'EK43',
  category: ProductCategory.GRINDER,
  condition: ProductCondition.REFURBISHED,
  summary: 'Máy xay cà phê thương mại <đã kiểm tra> & bảo hành 6 tháng.',
  description: 'Lưỡi xay 98 mm.\n\nPhù hợp quán cà phê đặc sản.',
  specifications: [{ label: 'Công suất', value: '1.300 W' }],
  priceVnd: 45_000_000n,
  status: ProductStatus.PUBLISHED,
  images: [image],
})

const summary: ProductSummary = create(ProductSummarySchema, {
  id: product.id,
  slug: product.slug,
  name: product.name,
  brand: product.brand,
  model: product.model,
  category: product.category,
  condition: product.condition,
  summary: product.summary,
  priceVnd: product.priceVnd,
  status: product.status,
  cover: image,
  imageCount: 1,
})

const contact = create(SiteContactSchema, {
  companyName: 'Vietstar Test',
  phone: '0901 234 567',
  email: 'sales@example.test',
  address: '12  Nguyễn Huệ,\nQuận 1, TP.HCM',
  businessHours: 'Thứ hai – Thứ năm: 07:00–17:00\nThứ sáu – Thứ bảy: 07:00–11:30, 13:00–22:00\nChủ nhật: Nghỉ',
  zaloPhone: '0901234567',
})

/**
 * `trustedOrigin`: like the API, public calls without that Origin are refused
 * (PERMISSION_DENIED), so a renderer that does not name it fails the smoke test.
 */
export async function startStubBackend(trustedOrigin: string): Promise<StubBackend> {
  const headers: IncomingHttpHeaders[] = []
  let failing = false
  const guard = (context: HandlerContext) => {
    if (context.requestHeader.get('origin') !== trustedOrigin) throw new ConnectError('permission denied', Code.PermissionDenied)
    if (failing) throw new ConnectError('database unavailable', Code.Unavailable)
  }
  const routes = (router: ConnectRouter) =>
    router.service(PublicCatalogService, {
      getSiteContact: (_request, context) => {
        guard(context)
        return { contact }
      },
      getLeadConsent: (_request, context) => {
        guard(context)
        return { consent: { version: '2026-12-v1', text: 'Tôi đồng ý để Vietstar Test liên hệ với tôi qua số điện thoại này.' } }
      },
      listPublishedProducts: (request, context) => {
        guard(context)
        const matches =
          (request.search && !product.name.toLowerCase().includes(request.search.toLowerCase())) ||
          (request.category !== ProductCategory.UNSPECIFIED && request.category !== product.category) ||
          (request.condition !== ProductCondition.UNSPECIFIED && request.condition !== product.condition)
            ? []
            : [summary]
        return { products: matches, nextPageToken: '' }
      },
      getPublishedProduct: (request, context) => {
        guard(context)
        if (request.slug !== product.slug) throw new ConnectError('product not found', Code.NotFound)
        return { product }
      },
    })
  const handler = connectNodeAdapter({ routes, grpcWeb: true, connect: false, grpc: false })
  let revision: string | undefined
  const server: Server = createServer((req, res) => {
    headers.push(req.headers)
    if (req.url === '/internal/catalog-revision') {
      const known = revision !== undefined && !failing
      res.writeHead(known ? 200 : 404, { 'content-type': 'text/plain' }).end(known ? revision : '')
      return
    }
    handler(req, res)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('stub backend has no port')
  return {
    url: `http://127.0.0.1:${address.port}`,
    headers,
    fail: (value) => {
      failing = value
    },
    revision: (value) => {
      revision = value
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve()
        })
      }),
  }
}
