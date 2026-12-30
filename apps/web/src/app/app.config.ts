import { type ApplicationConfig, provideBrowserGlobalErrorListeners, provideZonelessChangeDetection } from '@angular/core'
import { provideClientHydration, withEventReplay } from '@angular/platform-browser'
import {
  provideRouter,
  withComponentInputBinding,
  withInMemoryScrolling,
  withNavigationErrorHandler,
  withRouterConfig,
} from '@angular/router'
import { provideBrowserTransport } from './core/api/browser-transport'
import { provideErrorReporting } from './core/error-reporter'
import { reloadOnStaleChunk } from './core/routing/chunk-reload'
import { provideSessionHooks } from './core/session/session-expiry'
import { provideDocumentTitles } from './core/seo/page-title'
import { routes } from './app.routes'

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideErrorReporting(),
    provideZonelessChangeDetection(),
    provideRouter(
      routes,
      withComponentInputBinding(),
      withRouterConfig({ paramsInheritanceStrategy: 'always', canceledNavigationResolution: 'computed' }),
      withInMemoryScrolling({ scrollPositionRestoration: 'enabled', anchorScrolling: 'enabled' }),
      withNavigationErrorHandler(reloadOnStaleChunk),
    ),
    provideClientHydration(withEventReplay()),
    provideBrowserTransport(),
    provideSessionHooks(),
    provideDocumentTitles(),
  ],
}
