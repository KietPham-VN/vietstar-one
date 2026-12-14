import { inject, Injectable, type Provider } from '@angular/core'
import { type RouterStateSnapshot, TitleStrategy } from '@angular/router'
import { DocumentMeta } from './document-meta'

/** Suffix of every staff and sign-in page's title. */
export const APP_TITLE = 'Vietstar One'

/**
 * Staff pages and the sign-in page take their title from the route's
 * `title` and are never indexed. Website pages (route data `seo: true`)
 * write their own title and link-preview tags once their data has loaded.
 */
@Injectable()
export class StaffTitleStrategy extends TitleStrategy {
  private readonly meta = inject(DocumentMeta)

  override updateTitle(snapshot: RouterStateSnapshot): void {
    let route = snapshot.root
    while (route.firstChild) route = route.firstChild
    if (route.data['seo'] === true) return
    const title = this.buildTitle(snapshot)
    this.meta.noindex(title ? `${title} | ${APP_TITLE}` : APP_TITLE)
  }
}

export function provideDocumentTitles(): Provider {
  return { provide: TitleStrategy, useClass: StaffTitleStrategy }
}
