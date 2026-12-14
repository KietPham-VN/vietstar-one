import { ApplicationInitStatus, provideZonelessChangeDetection } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideKeycloakifyAngular } from '@keycloakify/angular/login/providers/keycloakify-angular'
import { getI18n } from '../login/i18n'
import type { KcContext } from '../login/KcContext'
import { classes, doMakeUserConfirmPassword, doUseDefaultCss, getKcPage } from '../login/KcPage'
import { forceVietnamese } from '../login/locale'
import { getMockContext } from '../login/mocks'
import { TemplateComponent } from '../login/template/template.component'

export interface RenderedPage {
  root: HTMLElement
  kcContext: KcContext
  /** Everything a user can read or hear: text, control values, labels, alt text and the document title. */
  visibleText: () => string
  destroy: () => void
}

/** Renders a page exactly as Keycloak would: the Vietstar template with the page chosen by getKcPage. */
export async function renderPage(pageId: KcContext['pageId'], variant = 'default'): Promise<RenderedPage> {
  const kcContext = forceVietnamese(getMockContext(pageId, variant))
  const kcPage = await getKcPage(pageId)

  TestBed.resetTestingModule()
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      provideKeycloakifyAngular({ kcContext, classes, getI18n, doUseDefaultCss, doMakeUserConfirmPassword }),
    ],
  })
  await TestBed.inject(ApplicationInitStatus).donePromise

  const fixture = TestBed.createComponent(TemplateComponent)
  fixture.componentRef.setInput('page', kcPage.PageComponent)
  fixture.componentRef.setInput('userProfileFormFields', kcPage.UserProfileFormFieldsComponent)
  fixture.autoDetectChanges()
  await fixture.whenStable()
  // Pages created by the template's effect render in the next pass.
  await new Promise((resolve) => setTimeout(resolve))
  await fixture.whenStable()

  const root = fixture.nativeElement as HTMLElement
  return {
    root,
    kcContext,
    visibleText: () => {
      const parts = [document.title, root.textContent ?? '']
      root.querySelectorAll<HTMLElement>('input, button, img, [aria-label], [title], [placeholder]').forEach((element) => {
        if (element instanceof HTMLInputElement && element.type !== 'hidden' && element.type !== 'password' && element.type !== 'text')
          parts.push(element.value)
        for (const attribute of ['aria-label', 'title', 'placeholder', 'alt']) {
          const value = element.getAttribute(attribute)
          if (value) parts.push(value)
        }
      })
      return parts.join('\n').replace(/\s+/g, ' ')
    },
    destroy: () => fixture.destroy(),
  }
}
