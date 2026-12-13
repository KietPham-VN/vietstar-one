import { type ApplicationConfig, mergeApplicationConfig } from '@angular/core'
import { provideServerRendering, withRoutes } from '@angular/ssr'
import { provideServerTransport } from './core/api/server-transport'
import { providePublicOrigin } from './core/seo/server-origin'
import { appConfig } from './app.config'
import { serverRoutes } from './app.routes.server'

export const serverConfig: ApplicationConfig = mergeApplicationConfig(appConfig, {
  providers: [provideServerRendering(withRoutes(serverRoutes)), provideServerTransport(), providePublicOrigin()],
})
