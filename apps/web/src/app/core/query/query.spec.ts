import type { JsonValue } from '@bufbuild/protobuf'
import { ChangeDetectionStrategy, Component, makeStateKey, provideZonelessChangeDetection, TransferState } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { createRouterTransport } from '@connectrpc/connect'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { describe, expect, it } from 'vitest'
import { API_TRANSPORT } from '../api/api-transport'
import { injectQuery } from './query'
import { queryKey } from './query-client'

const method = PublicCatalogService.method.getSiteContact

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p>{{ contact.data()?.contact?.companyName ?? 'đang tải' }}</p>`,
})
class ContactName {
  readonly contact = injectQuery(() => ({ method, input: {} }))
}

describe('injectQuery', () => {
  // Regression: seeding the cache from TransferState wrote to signals while
  // the query's computed ran (NG0600), which broke every hydrated public page.
  it('shows the response the server rendered with and does not load it again during hydration', async () => {
    let calls = 0
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        {
          provide: API_TRANSPORT,
          useValue: createRouterTransport((router) => {
            router.service(PublicCatalogService, {
              getSiteContact: () => {
                calls++
                return { contact: { companyName: 'Từ máy chủ API' } }
              },
            })
          }),
        },
      ],
    })
    // What the server put in the page: the response as protobuf JSON.
    TestBed.inject(TransferState).set(makeStateKey<JsonValue>(queryKey(method, {})), { contact: { companyName: 'Vietstar Test' } })

    const fixture = TestBed.createComponent(ContactName)
    await fixture.whenStable()

    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Vietstar Test')
    expect(calls).toBe(0)
  })
})
