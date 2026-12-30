import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { PRELOAD_TIMEOUT_MS } from '../render-app'
import { EXAMPLES } from './examples'
import { galleryProviders } from './gallery'
import { GalleryApp } from './gallery-app'

async function open(url: string) {
  TestBed.configureTestingModule({ providers: galleryProviders })
  const fixture = TestBed.createComponent(GalleryApp)
  const router = TestBed.inject(Router)
  const root = fixture.nativeElement as HTMLElement
  const go = async (target: string) => {
    await router.navigateByUrl(target)
    await fixture.whenStable()
  }
  await go(url)
  return { root, router, go }
}

/** Text only the finished example shows: its data loaded and no error state took its place. */
const SHOWN: Readonly<Record<string, string>> = {
  foundations: 'Điều khiển của POS',
  'staff-list': '25 sản phẩm trên trang này',
  'staff-form': 'Giá tham khảo đã gồm thuế giá trị gia tăng (VND)',
  'staff-detail/p-01': '128.500.000 VND',
  report: '1.100.000',
  leads: '3 yêu cầu trên trang này',
  states: 'Phiên làm việc đã hết hạn',
  hints: 'Gợi ý chỉ hiện khi chữ không đủ chỗ.',
  'pos-sheet': 'Bạc xỉu',
  'public-card': 'Bộ dụng cụ pha chế',
}

describe('the reference gallery', () => {
  beforeAll(async () => {
    await Promise.all(
      EXAMPLES.map(async (example) => {
        await example.load()
      }),
    )
  }, PRELOAD_TIMEOUT_MS)

  it.each(EXAMPLES.map(({ path }) => path))('renders %s with its data', async (path) => {
    const { root } = await open(`/${path}`)
    const example = root.querySelector(`[data-testid="gallery-${path.split('/')[0] ?? ''}"]`)
    const text = example?.textContent.replace(/\s+/g, ' ') ?? ''
    expect(text).toContain(SHOWN[path])
    if (path !== 'states') expect(text).not.toContain('Không thể tải dữ liệu')
    expect(root.querySelectorAll('h1')).toHaveLength(1)
  })

  it('shows what a form says when somebody else changed its record', async () => {
    const { root } = await open('/states')
    const state = root.querySelector('[data-testid="state-changed-elsewhere"]')
    expect(state?.querySelector('[role="alert"]')?.textContent).toContain('Đã được người khác thay đổi')
    expect(state?.querySelector('button')?.textContent).toContain('Bỏ thay đổi của tôi')
  })

  it('links every example from the index', async () => {
    const { root } = await open('/')
    const links = [...root.querySelectorAll('main a')].map((link) => link.getAttribute('href'))
    expect(links).toEqual(expect.arrayContaining(EXAMPLES.map(({ path }) => `/${path}`)))
  })

  it('tells a filter that matches nothing from an empty list', async () => {
    const { root, go } = await open('/staff-list?q=khong-co')
    expect(root.textContent).toContain('Không có sản phẩm phù hợp với bộ lọc')
    await go('/staff-list')
    expect(root.querySelectorAll('tbody a[href="/staff-detail/p-01"]')).toHaveLength(2)
  })

  it('keeps the filters of the leads in the address', async () => {
    const { root, router } = await open('/admin/leads?contacted=yes')
    expect(router.url).toBe('/leads?contacted=yes')
    expect(root.textContent).toContain('1 yêu cầu trên trang này')
  })

  it('searches the brand too, and lists products without a price last in either direction', async () => {
    const { root, go } = await open('/staff-list?q=sao%20mai')
    expect(root.querySelector('tbody')?.textContent).toContain('Bộ dụng cụ pha chế')
    for (const sort of ['price', '-price']) {
      await go(`/staff-list?sort=${sort}`)
      expect(root.querySelector('tbody a[href^="/staff-detail/"]')?.closest('tr')?.textContent, sort).toMatch(/\d\.\d{3}/)
    }
  })

  it('creates nothing from a form with a missing required field', async () => {
    const { root, router } = await open('/staff-form')
    root.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
    await vi.waitFor(() => {
      expect(root.querySelectorAll('[role="alert"]')).toHaveLength(2)
    })
    expect(router.url).toBe('/staff-form')
  })
})
