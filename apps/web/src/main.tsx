import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { AppRoot } from './app-root'
import { createApp } from './create-app'

const app = createApp()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppRoot app={app} />
  </StrictMode>,
)
