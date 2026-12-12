import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { AppRoot } from './app-root'
import { createApp } from './create-app'
import { i18nReady } from './i18n'
import { installPreloadErrorHandler } from './lib/chunk-reload'
import { listenForSignOut } from './lib/session-broadcast'

installPreloadErrorHandler()
const app = createApp()
listenForSignOut(app.handleSessionExpired)

void i18nReady.then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppRoot app={app} />
    </StrictMode>,
  )
})
