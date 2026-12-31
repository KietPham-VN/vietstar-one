import { type ApplicationConfig, mergeApplicationConfig } from '@angular/core'
import { provideServerRendering, withRoutes } from '@angular/ssr'
import { provideServerAnalyticsId } from './core/analytics/server-analytics-id'
import { provideServerTransport } from './core/api/server-transport'
import { provideServerErrorReporting } from './core/server-error-handler'
import { providePublicOrigin } from './core/seo/server-origin'
import { appConfig } from './app.config'
import { serverRoutes } from './app.routes.server'

export const serverConfig: ApplicationConfig = mergeApplicationConfig(appConfig, {
  providers: [
    provideServerRendering(withRoutes(serverRoutes)),
    provideServerErrorReporting(),
    provideServerTransport(),
    providePublicOrigin(),
    provideServerAnalyticsId(),
  ],
})
