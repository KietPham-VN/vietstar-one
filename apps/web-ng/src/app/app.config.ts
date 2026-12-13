import { type ApplicationConfig, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core'
import { provideClientHydration, withEventReplay } from '@angular/platform-browser'
import { provideRouter, withComponentInputBinding, withInMemoryScrolling, withNavigationErrorHandler, withRouterConfig } from '@angular/router'
import { provideBrowserTransport } from './core/api/browser-transport'
import { reloadOnStaleChunk } from './core/routing/chunk-reload'
import { provideDocumentTitles } from './core/seo/page-title'
import { provideZorro } from './core/ui-config/zorro'
import { routes } from './app.routes'

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    provideRouter(
      routes,
      withComponentInputBinding(),
      withRouterConfig({ paramsInheritanceStrategy: 'always' }),
      withInMemoryScrolling({ scrollPositionRestoration: 'enabled', anchorScrolling: 'enabled' }),
      withNavigationErrorHandler(reloadOnStaleChunk),
    ),
    provideClientHydration(withEventReplay()),
    provideBrowserTransport(),
    provideDocumentTitles(),
    provideZorro(),
  ],
}
