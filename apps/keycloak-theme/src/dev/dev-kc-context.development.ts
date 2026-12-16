import type { KcContext } from '../login/KcContext'

/**
 * Development only (`task theme:dev`): renders a page with a Keycloakify mock
 * context chosen from the query string, e.g. `/?page=login.ftl&variant=invalid`.
 * See src/login/mocks.ts for the available pages and variants.
 */
export async function loadDevKcContext(): Promise<KcContext | undefined> {
  const { getMockContext, mockPages } = await import('../login/mocks')
  const params = new URLSearchParams(window.location.search)
  const page = params.get('page') ?? 'login.ftl'
  const variant = params.get('variant') ?? 'default'
  const entry = mockPages.find((candidate) => candidate.pageId === page && candidate.variant === variant)
  if (entry === undefined) {
    console.warn(
      'No mock for page=%s variant=%s. Available: %s',
      page,
      variant,
      mockPages.map((m) => `${m.pageId}:${m.variant}`).join(', '),
    )
    return getMockContext('login.ftl', 'default')
  }
  return getMockContext(entry.pageId, entry.variant)
}
