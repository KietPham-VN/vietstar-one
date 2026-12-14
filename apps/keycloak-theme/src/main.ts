import { bootstrapApplication } from '@angular/platform-browser'
import { appConfig } from './app.config'
import { loadDevKcContext } from './dev/dev-kc-context'
import { bootstrapKcApplication } from './kc.gen'
import type { KcContext } from './login/KcContext'
import { forceVietnamese } from './login/locale'

void (async () => {
  const kcContext: KcContext | undefined = window.kcContext ?? (await loadDevKcContext())

  if (kcContext === undefined) {
    const { NoContextComponent } = await import('./no-context.component')
    await bootstrapApplication(NoContextComponent, appConfig)
    return
  }

  await bootstrapKcApplication({
    kcContext: forceVietnamese(kcContext),
    bootstrapApplication: ({ KcRootComponent, kcProvider }) =>
      bootstrapApplication(KcRootComponent, {
        ...appConfig,
        providers: [...appConfig.providers, kcProvider],
      }),
  })
})()
