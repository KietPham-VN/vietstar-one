import { createGrpcWebTransport } from '@connectrpc/connect-web'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

const queryClient = new QueryClient()
const transport = createGrpcWebTransport({
  baseUrl: window.location.origin,
  defaultTimeoutMs: 5_000,
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App transport={transport} />
    </QueryClientProvider>
  </StrictMode>,
)
