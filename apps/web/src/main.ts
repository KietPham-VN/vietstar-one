import { bootstrapApplication } from '@angular/platform-browser'
import { App } from './app/app'
import { appConfig } from './app/app.config'
import { startTelemetry } from './app/core/telemetry/telemetry'

bootstrapApplication(App, appConfig)
  .then(startTelemetry)
  .catch((error: unknown) => {
    console.error(error)
  })
