import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// The stylesheet is linked from index.html, render-blocking, not imported here.
import { AppRoot } from './app-root'
import { createApp } from './create-app'
import { installPreloadErrorHandler } from './lib/chunk-reload'
import { listenForSessionEvent } from './lib/session-broadcast'

installPreloadErrorHandler()
const app = createApp()
listenForSessionEvent('signed-out', app.handleSignedOutElsewhere)

function render() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppRoot app={app} />
    </StrictMode>,
  )
}

// React's first commit replaces the server-rendered website content in #root.
// Resolving the first route (its lazily loaded page) beforehand makes that
// commit the complete page; rendering at once would commit an empty root
// while the page chunk downloads. The server content stays on screen
// meanwhile. A failed load still renders, so the route shows its error state.
app.router.load().then(render, render)
